// A made-up feature, for the tests of the plug-in system (tests/integration/features.test.mjs).
// It is also the smallest complete example of the contract in docs/14_BUILDING_FEATURES.md.
import { q, withTenantConn, ok, created, notFound, farmOf, raiseAlerts, queueEmail, renderEmail } from '../../../../api/v1/farm/kit.mjs';

async function show(req, res, { farmId }) {
  const farm = await withTenantConn(req, (c) => farmOf(c, farmId, req.tenant.id));
  if (!farm) return notFound(res);
  ok(res, { farm: farm.name });
}

async function note(req, res, { farmId }) {
  const n = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, req.tenant.id))) return null;
    await queueEmail(c, req.tenant.id, { template: 'demoHello', vars: { who: 'there' }, to: 'managers' });
    return raiseAlerts(c, { tenantId: req.tenant.id, farmId, note: 'A note from the demo feature.' },
      [{ category: 'demo-note', severity: 'medium', title: 'Demo note', summary: 'Nothing happened.', dedupKey: 'demo-note:today' }]);
  });
  if (n === null) return notFound(res);
  created(res, { raised: n });
}

export default {
  name: 'demo',
  routes: [
    { method: 'GET', path: '/farm/farms/:farmId/demo', capability: 'demo', reading: true, needs: 'view', handler: show },
    { method: 'POST', path: '/farm/farms/:farmId/demo', capability: 'demo', needs: 'alerts', handler: note },
    { method: 'GET', path: '/farm/demo/staff', needs: 'operator', handler: (_req, res) => ok(res, { staff: true }) },
    { method: 'GET', path: '/farm/demo/things/:thing(slug)', needs: 'owner', handler: (_req, res, { thing }) => ok(res, { thing }) },
  ],
  alertKinds: { demo: ['demo-note'] },
  emails: { demoHello: ({ who }) => renderEmail({ subject: `Hello ${who}`, preheader: 'A test', title: 'Hello', blocks: [{ kind: 'paragraph', text: `Hello ${who}.` }] }) },
  on: {
    // The test creates public.demo_seen. A report whose title is "boom" cannot be handled.
    'report.created.v1': async (e) => {
      const { rows: [r] } = await q('SELECT title FROM farm.report WHERE id = $1 AND tenant_id = $2', [e.payload.report_id, e.tenant_id]);
      if (r?.title === 'boom') throw new Error('cannot handle boom');
      await q('INSERT INTO public.demo_seen (event_id, what) VALUES ($1, $2)', [e.id, `report:${r?.title}`]);
    },
    'alert.created.v1': (e) => q('INSERT INTO public.demo_seen (event_id, what) VALUES ($1, $2)', [e.id, `alert:${e.payload.category}`]),
  },
  reports: {
    'demo-note': { capability: 'demo', scope: 'account',
      build: async (_req, { input }) => (input?.empty ? { empty: true } : { title: input?.title ?? 'Demo note', summary: 'A demo.', body: { lines: ['one', 'two'], version: 99, kind: 'forged' } }) },
  },
  workers: [{ name: 'idle', everyMs: 60_000, run: async () => {} }],
};
