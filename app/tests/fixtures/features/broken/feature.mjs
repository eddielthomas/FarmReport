// A feature that does not say what its route needs. It must be left out.
export default { name: 'broken', routes: [{ method: 'GET', path: '/farm/broken', handler: (_req, res) => res.end('open to all') }] };
