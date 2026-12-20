// Demo data stays out of real databases.
//
// A migration whose header (its first HEADER_LINES lines) has a line starting `-- demo-seed`
// only adds demo customers, demo people or pilot access codes. It runs only when the
// database is being made for development (and tests, whose harness runs in development).
// Anywhere else the runner records it as done without running it, so a new production
// database never gets those rows and a later start in another mode cannot add them.
// A marked file must hold no schema changes; tests/unit/demo-seed.test.mjs checks that.
// See docs/core/demo-data.md.

export const HEADER_LINES = 5;

export const isDemoSeed = (sql) => {
  const head = String(sql ?? '').split(/\r?\n/, HEADER_LINES).join('\n');
  return /^--[ \t]*demo-seed\b/m.test(head);
};

export const seedDemoWanted = (env = process.env) => env.NODE_ENV === 'development';
