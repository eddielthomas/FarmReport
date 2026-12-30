// =============================================================================
// /api/v1/platform/*: the operator's control page. Platform administrators only
// (checked once, in index.mjs, before any of these run).
// -----------------------------------------------------------------------------
//   GET    /platform/catalogue                       everything, with what blocks it
//   PUT    /platform/capabilities/:id                {credits, unit, limits_text, name, summary}
//   POST   /platform/capabilities/:id/state          {state, reason}
//   PUT    /platform/capabilities/:id/checks/:gate   {evidence, cost_usd?}
//   DELETE /platform/capabilities/:id/checks/:gate
//   POST   /platform/capabilities/:id/testers        {tenant, farm_id?}
//   DELETE /platform/testers/:id
//   PUT    /platform/alert-emails/:kind              {emails, reason} one alert kind's email switch
//   PUT    /platform/plans/:id                       {price, limits, credits, capabilities, included} drafts only
//   POST   /platform/plans/:id/draft                 a new draft copied from this version
//   POST   /platform/plans/:id/approve               {confirm: plan name}
//   PUT    /platform/plans/:id/stripe-prices         {prices: {slot: price id}} drafts only
//   PUT    /platform/packs/:id                       {credits, usd} drafts only
//   POST   /platform/packs/:id/draft                 a new draft copied from this version
//   POST   /platform/packs/:id/approve               {confirm: pack name}
//   PUT    /platform/packs/:id/stripe-prices         {prices: {pack: price id}} drafts only
// A plan or pack is approved only when Stripe confirms, at that moment, that its linked
// prices charge exactly what it says (docs/core/pay-sell.md).
// =============================================================================

import { q, withTx } from '../db/pool.mjs';
import { readBody, ok, created, badReq, notFound, send } from '../http.mjs';
import { recordAudit } from '../audit.mjs';
import { UUID_RE } from '../farm/gate.mjs';
import { adapterFor } from '../farm/scans/adapters.mjs';
import { getStripe, stripeConfigured } from '../billing/stripe.mjs';
import { slotsFor, linksOf, checkWithStripe, saveLinks, PRICE_ID_RE } from '../billing/plans.mjs';

const STATES = ['planned', 'testing', 'on', 'paused', 'retired'];
const GATES = ['tests', 'real_run', 'limits', 'cost'];
const UNITS = ['per_50_acres_pass', 'each', 'acre_month', 'acre'];
const actor = (req) => (UUID_RE.test(String(req.user?.sub ?? '')) ? req.user.sub : null);

async function cheapestCredit(client) {
  const { rows } = await client.query(`SELECT value FROM platform.setting WHERE key = 'credit_packs'`);
  return Math.min(...(rows[0]?.value ?? []).map((p) => p.usd / p.credits));
}

// Everything that stops `cap` from being switched on, in plain words. Empty: ready.
function blockers(cap, { states, perCredit }) {
  const out = [];
  if (!cap.built) return ['Not built yet'];
  if (cap.kind === 'scan' && !adapterFor(cap.id)) return ['Its reader is not installed on this server'];
  const checks = Object.fromEntries(cap.checks.map((c) => [c.gate, c]));
  if (!checks.tests) out.push('No record of passing automated tests');
  if (!checks.real_run) out.push('No record of a run on real farms');
  if (!cap.limits_text.trim()) out.push('Its limits are not written down');
  else if (!checks.limits) out.push('You have not approved the wording of its limits');
  if (cap.kind !== 'feature') {
    if (cap.credits === null) out.push('No credit price (use 0 if it is free)');
    else if (cap.credits > 0) {
      const price = cap.credits * perCredit;
      if (!checks.cost) out.push('Its cost per run has not been measured');
      else if (Number(checks.cost.cost_usd) >= price) {
        out.push(`It costs $${Number(checks.cost.cost_usd).toFixed(2)} but sells for as little as $${price.toFixed(2)}`);
      }
    }
  }
  for (const d of cap.depends_on) if (states[d]?.state !== 'on') out.push(`Needs "${states[d]?.name ?? d}" switched on first`);
  return out;
}

async function load(client, id = null) {
  const { rows } = await client.query(
    `SELECT c.*,
            COALESCE((SELECT json_agg(json_build_object('gate', k.gate, 'evidence', k.evidence, 'cost_usd', k.cost_usd, 'at', k.recorded_at) ORDER BY k.gate)
                        FROM platform.capability_check k WHERE k.capability_id = c.id), '[]') AS checks,
            COALESCE((SELECT json_agg(json_build_object('id', t.id, 'customer', n.display_name, 'farm', f.name) ORDER BY n.display_name)
                        FROM platform.capability_tester t JOIN iam.tenant n ON n.id = t.tenant_id
                        LEFT JOIN farm.farm_profile f ON f.id = t.farm_id WHERE t.capability_id = c.id), '[]') AS testers,
            (SELECT count(*)::int FROM platform.capability_interest i WHERE i.capability_id = c.id) AS interest,
            (SELECT count(DISTINCT i.tenant_id)::int FROM platform.capability_interest i WHERE i.capability_id = c.id) AS interested_customers
       FROM platform.capability c WHERE $1::text IS NULL OR c.id = $1 ORDER BY c.kind, c.sort`, [id]);
  return rows;
}

async function context(client) {
  const { rows } = await client.query('SELECT id, name, state FROM platform.capability');
  return { states: Object.fromEntries(rows.map((r) => [r.id, r])), perCredit: await cheapestCredit(client) };
}

export async function catalogue(_req, res) {
  const client = { query: q };
  const [caps, ctx] = [await load(client), await context(client)];
  const { rows: runs } = await q(
    `SELECT source AS id, count(*)::int AS runs, count(*) FILTER (WHERE status = 'failed')::int AS failed,
            percentile_cont(0.5) WITHIN GROUP (ORDER BY (result_summary->>'seconds')::float8)
              FILTER (WHERE status = 'complete') AS median_seconds, max(started_at) AS last_at
       FROM farm.scan WHERE started_at > now() - interval '30 days' GROUP BY source`);
  const { rows: spend } = await q(
    `SELECT capability_id AS id, sum(used)::int AS credits FROM billing.credit_hold
      WHERE created_at > now() - interval '30 days' GROUP BY capability_id`);
  const { rows: events } = await q(
    `SELECT e.capability_id AS id, e.from_state, e.to_state, e.reason, e.at, u.email AS by
       FROM platform.capability_event e LEFT JOIN iam.user_profile u ON u.id = e.actor_id ORDER BY e.id DESC LIMIT 100`);
  const { rows: plans } = await q(
    `SELECT p.*, COALESCE((SELECT json_agg(pc.capability_id ORDER BY pc.capability_id) FROM platform.plan_capability pc
                            WHERE pc.plan_version_id = p.id), '[]') AS capabilities,
            COALESCE((SELECT json_agg(pc.capability_id ORDER BY pc.capability_id) FROM platform.plan_capability pc
                       WHERE pc.plan_version_id = p.id AND pc.included), '[]') AS included,
            COALESCE((SELECT json_object_agg(pc.capability_id, pc.note) FROM platform.plan_capability pc
                       WHERE pc.plan_version_id = p.id AND pc.note <> ''), '{}') AS notes,
            (SELECT count(*)::int FROM billing.subscription s WHERE s.plan_version_id = p.id AND s.status IN ('active','trialing','past_due')) AS subscribers,
            COALESCE((SELECT json_object_agg(sp.slot, sp.stripe_price_id) FROM billing.stripe_price sp WHERE sp.plan_version_id = p.id), '{}') AS stripe_prices
       FROM platform.plan_version p ORDER BY p.sort, p.version DESC`);
  const { rows: packs } = await q(
    `SELECT k.*, (SELECT sp.stripe_price_id FROM billing.stripe_price sp WHERE sp.pack_id = k.id) AS stripe_price
       FROM platform.credit_pack k ORDER BY k.sort, k.version DESC`);
  const { rows: alertEmails } = await q(
    `SELECT a.kind, a.capability_id, a.emails, a.reason, a.updated_at, u.email AS by
       FROM platform.alert_kind_email a LEFT JOIN iam.user_profile u ON u.id = a.updated_by ORDER BY a.capability_id, a.kind`);
  const { rows: tenants } = await q(
    `SELECT t.slug, t.display_name AS name, COALESCE((SELECT json_agg(json_build_object('id', f.id, 'name', f.name) ORDER BY f.name)
        FROM farm.farm_profile f WHERE f.tenant_id = t.id AND f.archived_at IS NULL), '[]') AS farms
       FROM iam.tenant t WHERE t.status IN ('active','trial') ORDER BY t.display_name`);
  const by = (list) => Object.fromEntries(list.map((r) => [r.id, r]));
  const [runBy, spendBy] = [by(runs), by(spend)];
  ok(res, {
    capabilities: caps.map((c) => ({ ...c, blockers: c.state === 'on' ? [] : blockers(c, ctx), runs: runBy[c.id] ?? null, credits_30d: spendBy[c.id]?.credits ?? 0 })),
    plans, packs, events, customers: tenants, alert_emails: alertEmails,
  });
}

// Planned → Testing → On, and back. Only On needs the evidence; every move is recorded.
export async function setState(req, res, id) {
  const body = (await readBody(req)) || {};
  const to = body.state;
  const reason = String(body.reason ?? '').trim();
  if (!STATES.includes(to)) return badReq(res, 'invalid_state');
  if (!reason) return badReq(res, 'reason_required');
  const out = await withTx(async (c) => {
    // One switch at a time, so two changes cannot each rely on what the other undoes.
    await c.query(`SELECT pg_advisory_xact_lock(hashtextextended('platform.state', 0))`);
    const [cap] = await load(c, id);
    if (!cap) return { status: 404 };
    if (cap.state === to) return { status: 409, error: 'already_in_that_state' };
    if (to === 'testing' || to === 'paused') {
      if (!cap.built) return { status: 409, error: 'blocked', blockers: ['Not built yet'] };
      if (cap.kind === 'scan' && to === 'testing' && !adapterFor(id)) return { status: 409, error: 'blocked', blockers: ['Its reader is not installed on this server'] };
    }
    if (to === 'on') {
      const why = blockers(cap, await context(c));
      if (why.length) return { status: 409, error: 'blocked', blockers: why };
    }
    await c.query('UPDATE platform.capability SET state = $2, updated_at = now() WHERE id = $1', [id, to]);
    await c.query(
      'INSERT INTO platform.capability_event (capability_id, from_state, to_state, reason, actor_id) VALUES ($1, $2, $3, $4, $5)',
      [id, cap.state, to, reason.slice(0, 500), actor(req)]);
    return { status: 200, from: cap.state };
  });
  if (out.status === 404) return notFound(res);
  if (out.status !== 200) return send(res, out.status, { success: false, error: out.error, blockers: out.blockers ?? [] });
  recordAudit({ req, action: 'platform.capability.state', resource: 'platform.capability', resourceId: null, payload: { id, from: out.from, to, reason } });
  ok(res, { id, state: to });
}

export async function update(req, res, id) {
  const body = (await readBody(req)) || {};
  const set = {};
  if ('credits' in body) {
    if (body.credits !== null && !(Number.isInteger(body.credits) && body.credits >= 0)) return badReq(res, 'invalid_credits');
    set.credits = body.credits;
  }
  if ('unit' in body) {
    if (body.unit !== null && !UNITS.includes(body.unit)) return badReq(res, 'invalid_unit');
    set.unit = body.unit;
  }
  for (const k of ['name', 'summary']) if (k in body) {
    const v = String(body[k] ?? '').trim();
    if (!v) return badReq(res, `invalid_${k}`);
    set[k] = v.slice(0, 300);
  }
  if ('limits_text' in body) set.limits_text = String(body.limits_text ?? '').trim().slice(0, 2000);
  const keys = Object.keys(set);
  if (!keys.length) return badReq(res, 'no_fields_to_update');
  const out = await withTx(async (c) => {
    await c.query(`SELECT pg_advisory_xact_lock(hashtextextended('platform.state', 0))`);
    const [before] = await load(c, id);
    if (!before) return { status: 404 };
    const after = { ...before, ...set };
    // New wording has not been approved, whatever was approved before.
    const reworded = 'limits_text' in set && set.limits_text !== before.limits_text;
    if (reworded) after.checks = before.checks.filter((k) => k.gate !== 'limits');
    if (before.state === 'on') {
      const why = blockers(after, await context(c));
      if (why.length) return { status: 409, blockers: why };
    }
    if (reworded) await c.query(`DELETE FROM platform.capability_check WHERE capability_id = $1 AND gate = 'limits'`, [id]);
    await c.query(`UPDATE platform.capability SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() WHERE id = $1`,
      [id, ...keys.map((k) => set[k])]);
    return { status: 200 };
  });
  if (out.status === 404) return notFound(res);
  if (out.status !== 200) return send(res, 409, { success: false, error: 'pause_it_first', blockers: out.blockers });
  recordAudit({ req, action: 'platform.capability.update', resource: 'platform.capability', resourceId: null, payload: { id, ...set } });
  ok(res, { id, ...set });
}

// One alert kind's email switch (691). On screen the alerts show either way; this only
// decides whether new ones are also emailed. Kinds without a row are always emailed.
export async function setAlertEmails(req, res, kind) {
  const body = (await readBody(req)) || {};
  const reason = String(body.reason ?? '').trim();
  if (typeof body.emails !== 'boolean') return badReq(res, 'invalid_emails');
  if (!reason) return badReq(res, 'reason_required');
  const { rows } = await q(
    `UPDATE platform.alert_kind_email SET emails = $2, reason = $3, updated_by = $4, updated_at = now()
      WHERE kind = $1 RETURNING kind, capability_id, emails`, [kind, body.emails, reason.slice(0, 500), actor(req)]);
  if (!rows.length) return notFound(res);
  recordAudit({ req, action: 'platform.alert_email.set', resource: 'platform.alert_kind_email', resourceId: null, payload: { kind, emails: body.emails, reason } });
  ok(res, rows[0]);
}

export async function setCheck(req, res, id, gate) {
  if (!GATES.includes(gate)) return badReq(res, 'invalid_check');
  const body = (await readBody(req)) || {};
  const evidence = String(body.evidence ?? '').trim();
  if (!evidence) return badReq(res, 'evidence_required');
  const cost = gate === 'cost' ? body.cost_usd : null;
  if (gate === 'cost' && !(typeof cost === 'number' && Number.isFinite(cost) && cost >= 0)) return badReq(res, 'cost_required');
  const cap = await q('SELECT limits_text FROM platform.capability WHERE id = $1', [id]);
  if (!cap.rows.length) return notFound(res);
  if (gate === 'limits' && !cap.rows[0].limits_text.trim()) return badReq(res, 'write_the_limits_first');
  await q(
    `INSERT INTO platform.capability_check (capability_id, gate, evidence, cost_usd, recorded_by) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (capability_id, gate) DO UPDATE SET evidence = EXCLUDED.evidence, cost_usd = EXCLUDED.cost_usd,
       recorded_by = EXCLUDED.recorded_by, recorded_at = now()`, [id, gate, evidence.slice(0, 1000), cost, actor(req)]);
  recordAudit({ req, action: 'platform.capability.check', resource: 'platform.capability', resourceId: null, payload: { id, gate, evidence, cost_usd: cost } });
  ok(res, { id, gate });
}

export async function clearCheck(req, res, id, gate) {
  const { rows } = await q('SELECT state FROM platform.capability WHERE id = $1', [id]);
  if (!rows.length) return notFound(res);
  if (rows[0].state === 'on') return send(res, 409, { success: false, error: 'pause_it_first', blockers: [] });
  await q('DELETE FROM platform.capability_check WHERE capability_id = $1 AND gate = $2', [id, gate]);
  recordAudit({ req, action: 'platform.capability.check.clear', resource: 'platform.capability', resourceId: null, payload: { id, gate } });
  ok(res, { id, gate, cleared: true });
}

export async function addTester(req, res, id) {
  const body = (await readBody(req)) || {};
  const farmId = body.farm_id ?? null;
  if (farmId !== null && !UUID_RE.test(String(farmId))) return badReq(res, 'invalid_farm_id');
  const { rows } = await q(
    `INSERT INTO platform.capability_tester (capability_id, tenant_id, farm_id)
     SELECT c.id, t.id, $3::uuid FROM platform.capability c, iam.tenant t
      WHERE c.id = $1 AND t.slug = $2
        AND ($3::uuid IS NULL OR EXISTS (SELECT 1 FROM farm.farm_profile f WHERE f.id = $3 AND f.tenant_id = t.id))
     ON CONFLICT DO NOTHING RETURNING id`, [id, String(body.tenant ?? ''), farmId]);
  if (!rows.length) return badReq(res, 'unknown_or_already_testing');
  recordAudit({ req, action: 'platform.tester.add', resource: 'platform.capability', resourceId: null, payload: { id, tenant: body.tenant, farm_id: farmId } });
  created(res, { id: rows[0].id });
}

export async function removeTester(req, res, testerId) {
  const { rows } = await q('DELETE FROM platform.capability_tester WHERE id = $1 RETURNING capability_id', [testerId]);
  if (!rows.length) return notFound(res);
  recordAudit({ req, action: 'platform.tester.remove', resource: 'platform.capability', resourceId: null, payload: { id: rows[0].capability_id } });
  ok(res, { removed: true });
}

// --- plans --------------------------------------------------------------------------
// A draft may change amounts, never the shape the billing code reads.
function sameShape(a, b) {
  if (Array.isArray(a)) return Array.isArray(b) && b.length > 0 && b.every((x) => sameShape(a[0], x));
  if (a && typeof a === 'object') {
    return !!b && typeof b === 'object' && !Array.isArray(b)
      && Object.keys(a).sort().join() === Object.keys(b).sort().join() && Object.keys(a).every((k) => sameShape(a[k], b[k]));
  }
  if (typeof a === 'number') return typeof b === 'number' && Number.isFinite(b) && b >= 0;
  return typeof a === typeof b;
}

export async function updatePlan(req, res, id) {
  if (!UUID_RE.test(String(id))) return badReq(res, 'invalid_id');
  const body = (await readBody(req)) || {};
  const out = await withTx(async (c) => {
    const { rows: [p] } = await c.query('SELECT * FROM platform.plan_version WHERE id = $1 FOR UPDATE', [id]);
    if (!p) return { status: 404 };
    if (p.status !== 'draft') return { status: 409, error: 'approved_plans_are_fixed' };
    for (const k of ['price', 'limits', 'credits']) {
      if (!(k in body)) continue;
      if (!sameShape(p[k], body[k])) return { status: 400, error: `invalid_${k}` };
      await c.query(`UPDATE platform.plan_version SET ${k} = $2::jsonb, updated_at = now() WHERE id = $1`, [id, JSON.stringify(body[k])]);
    }
    if ('capabilities' in body) {
      if (!Array.isArray(body.capabilities)) return { status: 400, error: 'invalid_capabilities' };
      const known = await c.query('SELECT count(*)::int AS n FROM platform.capability WHERE id = ANY($1::text[])', [body.capabilities]);
      if (known.rows[0].n !== new Set(body.capabilities).size) return { status: 400, error: 'unknown_capability' };
      // Rows that stay keep their settings.
      await c.query('DELETE FROM platform.plan_capability WHERE plan_version_id = $1 AND capability_id <> ALL($2::text[])', [id, body.capabilities]);
      await c.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT DISTINCT $1::uuid, unnest($2::text[]) ON CONFLICT DO NOTHING', [id, body.capabilities]);
    }
    if ('included' in body) {
      if (!Array.isArray(body.included)) return { status: 400, error: 'invalid_included' };
      const inPlan = await c.query('SELECT count(*)::int AS n FROM platform.plan_capability WHERE plan_version_id = $1 AND capability_id = ANY($2::text[])', [id, body.included]);
      if (inPlan.rows[0].n !== new Set(body.included).size) return { status: 400, error: 'included_must_be_in_plan' };
      await c.query('UPDATE platform.plan_capability SET included = (capability_id = ANY($2::text[])) WHERE plan_version_id = $1', [id, body.included]);
    }
    return { status: 200, plan: p };
  });
  if (out.status === 404) return notFound(res);
  if (out.status !== 200) return send(res, out.status, { success: false, error: out.error });
  recordAudit({ req, action: 'platform.plan.update', resource: 'platform.plan_version', resourceId: id,
    payload: { before: { price: out.plan.price, limits: out.plan.limits, credits: out.plan.credits }, after: body } });
  ok(res, { id });
}

export async function draftPlan(req, res, id) {
  if (!UUID_RE.test(String(id))) return badReq(res, 'invalid_id');
  if (!(await q('SELECT 1 FROM platform.plan_version WHERE id = $1', [id])).rows.length) return notFound(res);
  const { rows } = await withTx(async (c) => {
    const made = await c.query(
      `INSERT INTO platform.plan_version (plan_key, version, name, audience, price, limits, credits, sort)
       SELECT plan_key, (SELECT max(version) + 1 FROM platform.plan_version v WHERE v.plan_key = p.plan_key), name, audience, price, limits, credits, sort
         FROM platform.plan_version p WHERE id = $1
       ON CONFLICT DO NOTHING RETURNING id, version`, [id]);
    if (made.rows.length) {
      await c.query(`INSERT INTO platform.plan_capability (plan_version_id, capability_id, note, included)
                     SELECT $2, capability_id, note, included FROM platform.plan_capability WHERE plan_version_id = $1`, [id, made.rows[0].id]);
    }
    return made;
  });
  if (!rows.length) return send(res, 409, { success: false, error: 'draft_already_exists' });
  recordAudit({ req, action: 'platform.plan.draft', resource: 'platform.plan_version', resourceId: rows[0].id, payload: { from: id } });
  created(res, rows[0]);
}

// ---- selling through Stripe ---------------------------------------------------------
const TABLE = { plan: 'platform.plan_version', pack: 'platform.credit_pack' };
const loadTarget = async (c, kind, id, lock = false) => {
  const { rows: [row] } = await c.query(`SELECT * FROM ${TABLE[kind]} WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id]);
  return row ? { kind, row } : null;
};
// What the plan or pack must charge, in a form that changes when any price does.
const priceOf = (t) => JSON.stringify(t.kind === 'pack' ? [t.row.credits, String(t.row.usd)] : t.row.price);

// Link Stripe prices to a draft. Stripe is asked about each, and a price that does not
// charge exactly what the draft says is refused, with why. Prices are made in Stripe by
// the owner or by scripts/billing/stripe-setup.mjs (which then links them through this).
export async function linkPrices(req, res, kind, id) {
  if (!UUID_RE.test(String(id))) return badReq(res, 'invalid_id');
  const body = (await readBody(req)) || {};
  const given = body.prices;
  if (!given || typeof given !== 'object' || Array.isArray(given) || Object.keys(given).length > 20) return badReq(res, 'invalid_prices');
  for (const v of Object.values(given)) if (typeof v !== 'string' || !PRICE_ID_RE.test(v)) return badReq(res, 'invalid_price_id');
  const target = await loadTarget({ query: q }, kind, id);
  if (!target) return notFound(res);
  if (target.row.status !== 'draft') return send(res, 409, { success: false, error: 'approved_plans_are_fixed' });
  let slots;
  try { slots = slotsFor(target); } catch { return send(res, 409, { success: false, error: 'price_shape_unknown' }); }
  if (Object.keys(given).some((k) => !slots.some((s) => s.slot === k))) return badReq(res, 'unknown_slot');
  const stripe = stripeConfigured() ? await getStripe() : null;
  if (!stripe) return send(res, 503, { success: false, error: 'stripe_not_configured' });
  const chosen = slots.filter((s) => Object.hasOwn(given, s.slot));
  let checked;
  try { checked = await checkWithStripe(stripe, chosen, given); }
  catch (err) { console.error('[platform] Stripe price check failed:', err?.message ?? err); return send(res, 502, { success: false, error: 'stripe_error' }); }
  if (checked.blockers.length) return send(res, 409, { success: false, error: 'stripe_prices_do_not_match', blockers: checked.blockers, detail: checked.blockers.join('. ') });
  const out = await withTx(async (c) => {
    const now = await loadTarget(c, kind, id, true);
    if (now.row.status !== 'draft' || priceOf(now) !== priceOf(target)) return { status: 409, error: 'changed_while_checking' };
    const used = await c.query(
      `SELECT 1 FROM billing.stripe_price WHERE stripe_price_id = ANY($1::text[])
          AND NOT (COALESCE(${kind === 'pack' ? 'pack_id' : 'plan_version_id'} = $2, false) AND slot = ANY($3::text[]))`,
      [Object.values(given), id, Object.keys(given)]);
    // A price sells one version only, so the price on a subscription names the version.
    if (used.rows.length) return { status: 409, error: 'price_already_used' };
    await saveLinks(c, target, chosen, checked.prices);
    return { status: 200 };
  });
  if (out.status !== 200) return send(res, out.status, { success: false, error: out.error });
  const links = await linksOf(target);
  recordAudit({ req, action: `platform.${kind}.stripe_prices`, resource: TABLE[kind], resourceId: id, payload: { prices: given } });
  ok(res, { id, linked: Object.keys(links), missing: slots.filter((s) => !links[s.slot]).map((s) => s.slot) });
}

// Approving is what lets a plan or pack be sold and its credits be charged, so it asks for
// its name back, and Stripe is asked, now, whether every linked price still charges
// exactly the amounts and interval being approved. A plan with nothing to sell (the
// trial) needs no prices.
async function approve(req, res, kind, id) {
  if (!UUID_RE.test(String(id))) return badReq(res, 'invalid_id');
  const body = (await readBody(req)) || {};
  const target = await loadTarget({ query: q }, kind, id);
  if (!target) return notFound(res);
  if (target.row.status !== 'draft') return send(res, 409, { success: false, error: 'not_a_draft' });
  if (body.confirm !== target.row.name) return send(res, 400, { success: false, error: kind === 'pack' ? 'confirm_with_pack_name' : 'confirm_with_plan_name' });
  let slots;
  try { slots = slotsFor(target); } catch { return send(res, 409, { success: false, error: 'price_shape_unknown' }); }
  const links = await linksOf(target);
  if (slots.length) {
    const stripe = stripeConfigured() ? await getStripe() : null;
    if (!stripe) return send(res, 409, { success: false, error: 'stripe_prices_not_ready', blockers: ['Payments are not connected (STRIPE_SECRET_KEY)'], detail: 'Payments are not connected (STRIPE_SECRET_KEY)' });
    let checked;
    try { checked = await checkWithStripe(stripe, slots, Object.fromEntries(Object.entries(links).map(([k, v]) => [k, v.stripe_price_id]))); }
    catch (err) { console.error('[platform] Stripe price check failed:', err?.message ?? err); return send(res, 502, { success: false, error: 'stripe_error' }); }
    if (checked.blockers.length) return send(res, 409, { success: false, error: 'stripe_prices_not_ready', blockers: checked.blockers, detail: checked.blockers.join('. ') });
  }
  const linkIds = (l) => JSON.stringify(Object.entries(l).map(([k, v]) => [k, v.stripe_price_id]).sort());
  const out = await withTx(async (c) => {
    const now = await loadTarget(c, kind, id, true);
    if (now.row.status !== 'draft') return { status: 409, error: 'not_a_draft' };
    // Nothing may change between Stripe's answer and the approval.
    if (priceOf(now) !== priceOf(target) || linkIds(await linksOf(now, c)) !== linkIds(links)) return { status: 409, error: 'changed_while_checking' };
    const key = kind === 'pack' ? 'pack_key' : 'plan_key';
    await c.query(`UPDATE ${TABLE[kind]} SET status = 'superseded', updated_at = now() WHERE ${key} = $1 AND status = 'approved'`, [target.row[key]]);
    await c.query(`UPDATE ${TABLE[kind]} SET status = 'approved', approved_by = $2, approved_at = now(), updated_at = now() WHERE id = $1`, [id, actor(req)]);
    return { status: 200 };
  });
  if (out.status !== 200) return send(res, out.status, { success: false, error: out.error });
  const r = target.row;
  recordAudit({ req, action: `platform.${kind}.approve`, resource: TABLE[kind], resourceId: id,
    payload: kind === 'pack' ? { pack: r.pack_key, version: r.version, credits: r.credits, usd: r.usd }
      : { plan: r.plan_key, version: r.version, price: r.price, stripe_prices: JSON.parse(linkIds(links)) } });
  ok(res, { id, status: 'approved' });
}
export const approvePlan = (req, res, id) => approve(req, res, 'plan', id);
export const approvePack = (req, res, id) => approve(req, res, 'pack', id);

// A draft pack's size and price. Approved packs never change: start a new draft.
export async function updatePack(req, res, id) {
  if (!UUID_RE.test(String(id))) return badReq(res, 'invalid_id');
  const body = (await readBody(req)) || {};
  const set = {};
  if ('credits' in body) {
    if (!(Number.isInteger(body.credits) && body.credits > 0 && body.credits <= 10_000_000)) return badReq(res, 'invalid_credits');
    set.credits = body.credits;
  }
  if ('usd' in body) {
    if (!(typeof body.usd === 'number' && Number.isFinite(body.usd) && body.usd > 0 && body.usd <= 1_000_000 && Math.abs(Math.round(body.usd * 100) - body.usd * 100) < 1e-6)) return badReq(res, 'invalid_usd');
    set.usd = body.usd;
  }
  if (!Object.keys(set).length) return badReq(res, 'no_fields_to_update');
  const out = await withTx(async (c) => {
    const t = await loadTarget(c, 'pack', id, true);
    if (!t) return { status: 404 };
    if (t.row.status !== 'draft') return { status: 409, error: 'approved_plans_are_fixed' };
    await c.query(`UPDATE platform.credit_pack SET credits = COALESCE($2, credits), usd = COALESCE($3, usd),
                      name = to_char(COALESCE($2, credits), 'FM999,999,999') || ' credits', updated_at = now() WHERE id = $1`,
      [id, set.credits ?? null, set.usd ?? null]);
    // A changed price no longer matches its Stripe price: link a new one.
    await c.query('DELETE FROM billing.stripe_price WHERE pack_id = $1', [id]);
    return { status: 200, before: t.row };
  });
  if (out.status === 404) return notFound(res);
  if (out.status !== 200) return send(res, out.status, { success: false, error: out.error });
  recordAudit({ req, action: 'platform.pack.update', resource: 'platform.credit_pack', resourceId: id,
    payload: { before: { credits: out.before.credits, usd: out.before.usd }, after: set } });
  ok(res, { id });
}

export async function draftPack(req, res, id) {
  if (!UUID_RE.test(String(id))) return badReq(res, 'invalid_id');
  if (!(await q('SELECT 1 FROM platform.credit_pack WHERE id = $1', [id])).rows.length) return notFound(res);
  const { rows } = await q(
    `INSERT INTO platform.credit_pack (pack_key, version, name, credits, usd, sort)
     SELECT pack_key, (SELECT max(version) + 1 FROM platform.credit_pack v WHERE v.pack_key = k.pack_key), name, credits, usd, sort
       FROM platform.credit_pack k WHERE id = $1
     ON CONFLICT DO NOTHING RETURNING id, version`, [id]);
  if (!rows.length) return send(res, 409, { success: false, error: 'draft_already_exists' });
  recordAudit({ req, action: 'platform.pack.draft', resource: 'platform.credit_pack', resourceId: rows[0].id, payload: { from: id } });
  created(res, rows[0]);
}
