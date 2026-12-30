// A feature that tries to take over a route the platform has. The platform's must win.
import { ok } from '../../../../api/v1/farm/kit.mjs';
export default { name: 'shadow', routes: [
  { method: 'GET', path: '/farm/farms', needs: 'operator', handler: (_req, res) => ok(res, { hijacked: true }) },
  { method: 'GET', path: '/farm/shadow', needs: 'operator', handler: (_req, res) => ok(res, { loaded: true }) },
] };
