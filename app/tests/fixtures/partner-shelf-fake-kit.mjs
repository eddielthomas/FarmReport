// A stand-in for farm/kit.mjs with everything in memory, for the partner shelf's handlers
// (tests/unit/partner-shelf-handlers.test.mjs). It answers the handlers' statements by
// what they are about, without reading the SQL: it shows what the handlers do with the
// answers and what they ask for, and nothing about whether the SQL is right. That is
// what tests/integration/partner-shelf.test.mjs is for.
import { randomUUID } from 'node:crypto';

export function fakeKit() {
  const world = {
    offers: [],          // rows of platform.partner_offer
    state: 'on',         // platform.capability.state of the shelf
    clicks: new Map(),   // offer id → how many
    farms: [],           // { id, tenantId, name, crops, lat, lon, alerts: [category], land: [{ soil }] }
    access: {},          // 'capability' or 'capability@farm id' → reason; not listed means 'ok'
    audits: [],
    asked: [],           // what was read or written, in order
  };
  let tick = 0;
  const now = () => new Date(Date.UTC(2026, 11, 18, 12, 0, tick++)).toISOString();
  const answer = (status) => (res, data) => { res.status = status; res.data = data; };

  async function q(sql, params = []) {
    if (/FROM platform\.capability\b/.test(sql)) {
      world.asked.push('read the switch');
      return { rows: world.state === null ? [] : [{ state: world.state }] };
    }
    if (/INSERT INTO platform\.partner_offer_click\b/.test(sql)) {
      world.asked.push('count a click');
      if (!world.offers.some((o) => o.id === params[0])) return { rows: [], rowCount: 0 };
      world.clicks.set(params[0], (world.clicks.get(params[0]) ?? 0) + 1);
      return { rows: [], rowCount: 1 };
    }
    if (/INSERT INTO platform\.partner_offer\b/.test(sql)) {
      world.asked.push('add an offer');
      const [name, summary, url, paid, rules, createdBy, max] = params;
      if (world.offers.some((o) => o.name.toLowerCase() === name.toLowerCase())) throw Object.assign(new Error('duplicate key'), { code: '23505' });
      if (world.offers.length >= max) return { rows: [], rowCount: 0 };
      const row = { id: randomUUID(), name, summary, url, paid, rules: JSON.parse(rules), created_by: createdBy, created_at: now(), updated_at: now() };
      world.offers.push(row);
      return { rows: [{ ...row }], rowCount: 1 };
    }
    if (/UPDATE platform\.partner_offer\b/.test(sql)) {
      world.asked.push('change an offer');
      const [id, name, summary, url, paid, rules] = params;
      const row = world.offers.find((o) => o.id === id);
      if (!row) return { rows: [], rowCount: 0 };
      if (world.offers.some((o) => o.id !== id && o.name.toLowerCase() === name.toLowerCase())) throw Object.assign(new Error('duplicate key'), { code: '23505' });
      const next = { name, summary, url, paid, rules: JSON.parse(rules) };
      const same = JSON.stringify(next) === JSON.stringify({ name: row.name, summary: row.summary, url: row.url, paid: row.paid, rules: row.rules });
      const linkChanged = row.url !== url;
      if (linkChanged) world.clicks.delete(id);
      Object.assign(row, next, same ? {} : { updated_at: now() });
      return { rows: [{ ...row, link_changed: linkChanged }], rowCount: 1 };
    }
    if (/DELETE FROM platform\.partner_offer\b/.test(sql)) {
      world.asked.push('remove an offer');
      const at = world.offers.findIndex((o) => o.id === params[0]);
      if (at < 0) return { rows: [], rowCount: 0 };
      const [gone] = world.offers.splice(at, 1); world.clicks.delete(gone.id);
      return { rows: [gone], rowCount: 1 };
    }
    if (/LEFT JOIN platform\.partner_offer_click\b/.test(sql)) {
      world.asked.push('list offers with counts');
      return { rows: world.offers.map((o) => ({ ...o, clicks: world.clicks.get(o.id) ?? 0, clicks_30d: world.clicks.get(o.id) ?? 0 })) };
    }
    if (/FROM platform\.partner_offer\b/.test(sql)) {
      world.asked.push('list offers');
      return { rows: world.offers.slice(0, params[0]).map((o) => ({ ...o })) };
    }
    throw new Error(`the stand-in does not know this statement: ${sql}`);
  }

  // Only ever answers about the tenant the request is for, as the tenant policies would.
  async function withTenantConn(req, fn) {
    const tenantId = req?.tenant?.id;
    if (!tenantId) throw new Error('withTenantConn_requires_tenant');
    return fn({ tenantId, query: async (sql, params = []) => {
      if (params[0] !== tenantId) throw new Error('a customer query must carry its own tenant id first');
      if (/FROM farm\.farm_profile\b/.test(sql)) {
        world.asked.push('list farms');
        return { rows: world.farms.filter((f) => f.tenantId === tenantId).slice(0, params[1]).map((f) => ({ id: f.id })) };
      }
      if (/FROM farm\.alert\b/.test(sql)) {
        world.asked.push(`read live alerts: ${params[2].join(',')}`);
        return { rows: world.farms.filter((f) => f.tenantId === tenantId && params[1].includes(f.id))
          .flatMap((f) => (f.alerts ?? []).filter((c) => params[2].includes(c)).map((category) => ({ farm_id: f.id, category }))) };
      }
      throw new Error(`the stand-in does not know this statement: ${sql}`);
    } });
  }

  const mine = (c, id, tenantId) => (c.tenantId === tenantId ? world.farms.find((f) => f.id === id && f.tenantId === tenantId) : null);
  const kit = {
    q, withTenantConn,
    readBody: async (req) => { if (req.broken) throw new Error('invalid_json'); return req.body ?? null; },
    ok: answer(200), created: answer(201),
    badReq: (res, error) => { res.status = 400; res.error = error; },
    notFound: (res) => { res.status = 404; res.error = 'not_found'; },
    send: (res, status, body) => { res.status = status; res.error = body?.error; res.data = body?.data; },
    recordAudit: ({ req, action, resourceId }) => { world.audits.push({ action, resourceId, by: req.user?.sub ?? null }); },
    access: async (_req, capability, opts = {}) => {
      world.asked.push(`may read ${capability}${opts.farmId ? ` on ${opts.farmId}` : ' (no farm named)'}${opts.reading ? '' : ' (not as reading)'}`);
      return world.access[`${capability}@${opts.farmId}`] ?? world.access[capability] ?? 'ok';
    },
    isOperator: (req) => (req.user?.roles ?? []).includes('platform:admin'),
    actor: (req) => req.user?.sub ?? null,
    farmOf: async (c, id, tenantId) => { const f = mine(c, id, tenantId); return f ? { id: f.id, name: f.name, crops: f.crops, lat: f.lat ?? null, lon: f.lon ?? null } : null; },
    landOf: async (c, id, tenantId) => { world.asked.push('read soil'); return mine(c, id, tenantId)?.land ?? []; },
  };
  return { kit, world };
}
