// =============================================================================
// partner-shelf/handlers.mjs: what each route does.
// -----------------------------------------------------------------------------
// The kit is handed in, so tests can run these against a stand-in
// (tests/unit/partner-shelf-handlers.test.mjs) as well as the real database
// (tests/integration/partner-shelf.test.mjs). What fits is decided in rules.mjs.
//
// The list and the counts are the operator's, kept in schema platform beside the
// catalogue (450_feat_partner-shelf.sql): one list for every customer, holding nothing
// about any customer, so they are read with q(). Customer requests have no rights on
// them. Everything about a customer is read inside withTenantConn with its tenant_id.
// =============================================================================

import { ALERT_KINDS, CHOICES, LIMITS, describe, needsOf, pick, readOffer, stateAt } from './rules.mjs';

const COLUMNS = 'id, name, summary, url, paid, rules, created_at, updated_at';

export function handlers(kit) {
  const { q, withTenantConn, readBody, ok, created, badReq, notFound, send, recordAudit, access, isOperator, farmOf, landOf, actor } = kit;

  // What we know about each of this customer's farms that some offer asks about. A fact
  // from a feature the customer cannot read on that farm is left out, the same as one we
  // do not have. Asked farm by farm: a feature in testing may be open on one farm only.
  async function farmFacts(req, needs) {
    const tenantId = req.tenant.id;
    const features = [...new Set([...(needs.drainage ? ['land-profile'] : []), ...needs.alerts.map((k) => ALERT_KINDS[k].feature)])];
    const { rows: farms } = await withTenantConn(req, (c) => c.query(
      `SELECT id FROM farm.farm_profile WHERE tenant_id = $1 AND status = 'active' ORDER BY created_at, id LIMIT $2`, [tenantId, LIMITS.farms]));
    if (!farms.length) return [];
    const may = new Map();   // farm id → the features this customer can read there
    for (const { id } of farms) {
      const said = await Promise.all(features.map((f) => access(req, f, { farmId: id, reading: true })));
      may.set(id, new Set(features.filter((_f, i) => said[i] === 'ok')));
    }
    return withTenantConn(req, async (c) => {
      const live = new Map();
      if (needs.alerts.length) {
        const { rows } = await c.query(
          `SELECT DISTINCT farm_id, category FROM farm.alert
            WHERE tenant_id = $1 AND farm_id = ANY($2::uuid[]) AND status IN ('open', 'ack') AND category = ANY($3::text[])`,
          [tenantId, farms.map((f) => f.id), needs.alerts]);
        for (const a of rows) {
          if (!may.get(a.farm_id)?.has(ALERT_KINDS[a.category]?.feature)) continue;
          live.set(a.farm_id, [...(live.get(a.farm_id) ?? []), a.category]);
        }
      }
      const out = [];
      for (const { id } of farms) {
        const farm = await farmOf(c, id, tenantId);
        if (!farm) continue;
        const soil = needs.drainage && may.get(id).has('land-profile');
        out.push({
          farm: farm.name, crops: Array.isArray(farm.crops) ? farm.crops : [], alerts: live.get(id) ?? [],
          state: needs.states ? stateAt(farm.lat, farm.lon) : null,
          // One list of drainage classes per field that has a soil profile; the others are unknown.
          soil: soil ? (await landOf(c, id, tenantId)).map((f) => f.soil?.data?.drainage).filter(Array.isArray) : [],
        });
      }
      return out;
    });
  }

  // → [{ offer, why }]: the offers this customer is shown, in order, at most LIMITS.shown.
  async function fitting(req) {
    const { rows: offers } = await q(
      `SELECT id, name, summary, url, paid, rules FROM platform.partner_offer ORDER BY created_at, id LIMIT $1`, [LIMITS.offers]);
    if (!offers.length) return [];   // an empty list reads nothing about anyone
    return pick(offers, await farmFacts(req, needsOf(offers)), LIMITS.shown);
  }

  async function shelf(req, res) {
    const shown = await fitting(req);
    ok(res, { offers: shown.map(({ offer: o, why }) => ({ id: o.id, name: o.name, summary: o.summary, url: o.url, paid: o.paid, why })) });
  }

  // One more opening of this link. Only an offer this caller is shown right now can be
  // counted: not one that fits but is past the first few, nor one for someone else (404,
  // so ids cannot be probed). Staff looking around are not customers and are not counted.
  async function click(req, res, { offerId }) {
    const shown = await fitting(req);
    if (!shown.some(({ offer }) => offer.id === String(offerId).toLowerCase())) return notFound(res);
    if (isOperator(req)) return ok(res, { counted: false });
    const { rowCount } = await q(
      `INSERT INTO platform.partner_offer_click (offer_id, day, clicks)
       SELECT id, current_date, 1 FROM platform.partner_offer WHERE id = $1
       ON CONFLICT (offer_id, day) DO UPDATE SET clicks = platform.partner_offer_click.clicks + 1`, [offerId]);
    if (!rowCount) return notFound(res);   // removed a moment ago
    ok(res, { counted: true });
  }

  // --- staff ------------------------------------------------------------------------
  const forStaff = (o) => ({ ...o, shown_to: describe(o.rules) });
  const taken = (res) => send(res, 409, { success: false, error: 'name_taken' });
  // A body that is not JSON, or is too large, is answered by the platform (400, 413).
  const read = async (req) => readOffer(await readBody(req, { limit: 64 * 1024 }));

  async function listAll(_req, res) {
    // The switch itself, not what this staff member's own account may do: staff may use
    // a capability in testing that customers cannot.
    const { rows: [cap] } = await q(`SELECT state FROM platform.capability WHERE id = 'partner-shelf'`);
    const { rows } = await q(
      `SELECT o.id, o.name, o.summary, o.url, o.paid, o.rules, o.created_at, o.updated_at,
              COALESCE(sum(k.clicks), 0)::int AS clicks,
              COALESCE(sum(k.clicks) FILTER (WHERE k.day > current_date - 30), 0)::int AS clicks_30d
         FROM platform.partner_offer o LEFT JOIN platform.partner_offer_click k ON k.offer_id = o.id
        GROUP BY o.id ORDER BY o.created_at, o.id LIMIT $1`, [LIMITS.offers]);
    ok(res, { offers: rows.map(forStaff), state: cap?.state ?? null, choices: CHOICES, limits: { name: LIMITS.name, summary: LIMITS.summary, offers: LIMITS.offers, shown: LIMITS.shown } });
  }

  async function add(req, res) {
    const { offer: o, error } = await read(req);
    if (error) return badReq(res, error);
    let row;
    try {
      ({ rows: [row] } = await q(
        `INSERT INTO platform.partner_offer (name, summary, url, paid, rules, created_by)
         SELECT $1::text, $2::text, $3::text, $4::boolean, $5::jsonb, $6::uuid WHERE (SELECT count(*) FROM platform.partner_offer) < $7::int
         RETURNING ${COLUMNS}`, [o.name, o.summary, o.url, o.paid, JSON.stringify(o.rules), actor(req), LIMITS.offers]));
    } catch (e) { if (e?.code === '23505') return taken(res); throw e; }
    if (!row) return badReq(res, 'too_many_offers');
    recordAudit({ req, action: 'farm.partner_offer.add', resource: 'platform.partner_offer', resourceId: row.id, payload: { after: o } });
    created(res, forStaff({ ...row, clicks: 0, clicks_30d: 0 }));
  }

  // The whole offer is sent again. Sending the same thing twice changes nothing.
  // A new link is a new destination: its count starts again from zero, in the same
  // statement, so openings of the old link are never shown against the new one.
  async function change(req, res, { offerId }) {
    const { offer: o, error } = await read(req);
    if (error) return badReq(res, error);
    let row;
    try {
      ({ rows: [row] } = await q(
        `WITH old AS (SELECT id, url FROM platform.partner_offer WHERE id = $1 FOR UPDATE),
              cleared AS (DELETE FROM platform.partner_offer_click k USING old WHERE k.offer_id = old.id AND old.url IS DISTINCT FROM $4::text RETURNING 1)
         UPDATE platform.partner_offer p SET name = $2::text, summary = $3::text, url = $4::text, paid = $5::boolean, rules = $6::jsonb,
                updated_at = CASE WHEN (p.name, p.summary, p.url, p.paid, p.rules) IS DISTINCT FROM ($2::text, $3::text, $4::text, $5::boolean, $6::jsonb) THEN now() ELSE p.updated_at END
           FROM old WHERE p.id = old.id
         RETURNING p.id, p.name, p.summary, p.url, p.paid, p.rules, p.created_at, p.updated_at, old.url IS DISTINCT FROM p.url AS link_changed`,
        [offerId, o.name, o.summary, o.url, o.paid, JSON.stringify(o.rules)]));
    } catch (e) { if (e?.code === '23505') return taken(res); throw e; }
    if (!row) return notFound(res);
    recordAudit({ req, action: 'farm.partner_offer.change', resource: 'platform.partner_offer', resourceId: offerId, payload: { after: o, count_reset: row.link_changed } });
    ok(res, forStaff(row));
  }

  async function remove(req, res, { offerId }) {
    const { rows: [gone] } = await q('DELETE FROM platform.partner_offer WHERE id = $1 RETURNING id, name, url, paid', [offerId]);
    if (!gone) return notFound(res);
    recordAudit({ req, action: 'farm.partner_offer.remove', resource: 'platform.partner_offer', resourceId: offerId, payload: { before: gone } });
    ok(res, { id: gone.id, removed: true });
  }

  return { shelf, click, listAll, add, change, remove };
}
