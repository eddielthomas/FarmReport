// =============================================================================
// farm/report-share.mjs: showing a report to someone without an account.
// -----------------------------------------------------------------------------
//   POST   /farm/reports/:id/share     {days}   → { token } shown once
//   GET    /farm/reports/:id/share     the links made for this report
//   DELETE /farm/reports/share/:id     stop a link
//   POST   /shared/report              {token}  the report itself; no sign-in
//
// The token is random and only its hash is kept. It travels after the # in the address,
// which browsers do not send to servers, so it stays out of access logs.
// =============================================================================

import { createHash, randomBytes } from 'node:crypto';
import { q, withTenantConn } from '../db/pool.mjs';
import { readBody, ok, created, badReq, notFound, send } from '../http.mjs';
import { recordAudit } from '../audit.mjs';
import { access } from '../platform/catalogue.mjs';
import { farmGate, UUID_RE } from './gate.mjs';
import { publicReference, referenceSql } from '../platform/demo-portfolio.mjs';

const hash = (t) => createHash('sha256').update(t).digest('hex');
const DAYS = [7, 30, 90];
const LIVE = 's.revoked_at IS NULL AND s.expires_at > now()';

export async function share(req, res, id) {
  if (!farmGate(req, res, 'farm.report.generate', 'report:generate')) return;
  const { days = 30 } = (await readBody(req)) || {};
  if (!DAYS.includes(days)) return badReq(res, 'invalid_days');
  const token = randomBytes(32).toString('base64url');
  const by = UUID_RE.test(String(req.user?.sub ?? '')) ? req.user.sub : null;
  const out = await withTenantConn(req, async (c) => {
    const { rows: [r] } = await c.query(`SELECT sections->>'version' AS version FROM farm.report WHERE id = $1 AND tenant_id = $2`, [id, req.tenant.id]);
    if (!r) return null;
    if (r.version !== '2') return { old: true };   // older reports hold internal details
    const { rows: [s] } = await c.query(
      `INSERT INTO farm.report_share (tenant_id, report_id, token_hash, created_by, expires_at) VALUES ($1, $2, $3, $4, now() + $5 * interval '1 day') RETURNING id, expires_at`,
      [req.tenant.id, id, hash(token), by, days]);
    return s;
  });
  if (!out) return notFound(res);
  if (out.old) return send(res, 409, { success: false, error: 'report_too_old_to_share' });
  recordAudit({ req, action: 'farm.report.share', resource: 'farm.report', resourceId: id, payload: { share_id: out.id, days } });
  created(res, { ...out, token });
}

export async function list(req, res, id) {
  if (!farmGate(req, res, 'farm.report.generate', 'report:generate')) return;
  const { rows } = await withTenantConn(req, (c) => c.query(
    `SELECT s.id, s.created_at, s.expires_at, s.views, s.last_viewed_at FROM farm.report_share s WHERE s.report_id = $1 AND s.tenant_id = $2 AND ${LIVE} ORDER BY s.created_at DESC`, [id, req.tenant.id]));
  ok(res, rows);
}

export async function stop(req, res, shareId) {
  if (!farmGate(req, res, 'farm.report.generate', 'report:generate')) return;
  const { rowCount } = await withTenantConn(req, (c) => c.query(
    'UPDATE farm.report_share SET revoked_at = now() WHERE id = $1 AND tenant_id = $2 AND revoked_at IS NULL', [shareId, req.tenant.id]));
  if (!rowCount) return notFound(res);
  recordAudit({ req, action: 'farm.report.unshare', resource: 'farm.report_share', resourceId: shareId, payload: {} });
  ok(res, { stopped: true });
}

// No sign-in: the token is the permission. Every way to fail looks the same.
export async function open(req, res) {
  const { token } = (await readBody(req)) || {};
  const gone = () => send(res, 404, { success: false, error: 'link_not_valid' });
  if (typeof token !== 'string' || !/^[\w-]{43}$/.test(token)) return gone();
  const { rows: [r] } = await q(
    `SELECT s.id AS share_id, s.tenant_id, r.farm_id, r.title, r.period_start, r.period_end, r.created_at, r.sections,
            ${referenceSql('r.farm_id', 'r.tenant_id')} AS public_reference
       FROM farm.report_share s JOIN farm.report r ON r.id = s.report_id AND r.tenant_id = s.tenant_id
       JOIN iam.tenant t ON t.id = s.tenant_id AND t.status IN ('active', 'trial')
      WHERE s.token_hash = $1 AND ${LIVE}`, [hash(token)]);
  if (!r || (await access({ tenant: { id: r.tenant_id } }, 'reports', { farmId: r.farm_id, reading: true })) !== 'ok') return gone();
  q('UPDATE farm.report_share SET views = views + 1, last_viewed_at = now() WHERE id = $1', [r.share_id]).catch(() => {});
  res.setHeader('cache-control', 'no-store');
  // farm_id only as null, for a report about the whole account (shown "as of"); a farm's id is not given out.
  // A public reference farm's banner (its words and source names only, no ids); other
  // reports' links answer exactly as before, without the key.
  const reference = publicReference(r.public_reference);
  ok(res, { title: r.title, period_start: r.period_start, period_end: r.period_end, created_at: r.created_at, sections: r.sections,
    ...(reference ? { public_reference: reference } : {}), ...(r.farm_id === null ? { farm_id: null } : {}) });
}
