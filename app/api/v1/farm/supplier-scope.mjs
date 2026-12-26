// =============================================================================
// farm/supplier-scope.mjs: people who see only one supplier's farms.
// -----------------------------------------------------------------------------
// A person's membership of an account may name one supplier (iam.user_profile.supplier_id).
// The database enforces it (380_supplier_scope.sql, bound by withTenantConn). The rules
// here give clear answers where the database alone would only hide rows. They are pure,
// so they are tested on their own (tests/unit/supplier-scope.test.mjs).
// Notes and the decisions behind them: docs/core/suppliers.md.
// =============================================================================

// Kept free of the database, so the rules load on their own.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The supplier this request is limited to, or null for the whole account.
export const scopeOf = (req) => (UUID_RE.test(String(req?.tenant?.supplier_id ?? '')) ? String(req.tenant.supplier_id).toLowerCase() : null);

// --- people ----------------------------------------------------------------------
// May `actor` set `target`'s supplier to `supplierId` (null = the whole account)?
// actor: { id, role, scope, operator }, target: { id, role }, roles as in iam/team.mjs.
// → null when allowed, or the reason it is not.
export function scopeChangeRefusal({ actor, target, supplierId }) {
  if (actor.scope) return 'limited_people_cannot_change_scopes';
  if (!actor.operator && actor.role !== 'owner' && actor.role !== 'manager') return 'owner_or_manager_required';
  if (target.id === actor.id) return 'cannot_change_your_own_scope';
  if (target.role === 'operator') return 'not_yours_to_change';
  if (supplierId && target.role === 'owner') return 'owners_see_the_whole_account';
  return null;
}

// --- farms -----------------------------------------------------------------------
// The supplier a new farm belongs to. A limited person's farms are always their supplier's.
// → { supplierId } | { error }
export function supplierForNewFarm(scope, asked) {
  if (!scope) return { supplierId: asked ?? null };
  if (asked && asked.toLowerCase() !== scope) return { error: 'farm_must_belong_to_your_supplier' };
  return { supplierId: scope };
}

// Moving a farm to another supplier (or to none). → null or the reason it is refused.
export const supplierChangeRefusal = (scope, asked) =>
  (!scope || (typeof asked === 'string' && asked.toLowerCase() === scope) ? null : 'farm_must_belong_to_your_supplier');

// --- account-wide screens --------------------------------------------------------
// What a limited person is shown of a screen that covers the whole account:
// 'part' — only their supplier's part, which reads true on its own;
// 'refuse' — a part would read as the whole (totals, shares, region figures).
// Screens not listed here are refused.
export const ACCOUNT_VIEWS = {
  'portfolio.rollup': 'refuse',      // "suppliers monitored", buyer totals
  'portfolio.regions': 'refuse',     // a region's figures would leave out the other suppliers there
  'portfolio.suppliers': 'part',     // one row: their own supplier
  'attention': 'part',               // a list of farms, each judged on its own
  // Account reports, by kind (report.<kind>). A kind not listed is refused, so a feature
  // that adds an account report holding buyer-wide totals is closed to them by default.
  'report.attention': 'part',
  'report.land': 'part',             // an outline they draw; holds no other farm
  'supplier-import': 'refuse',       // creates suppliers
};
export function accountView(view, scope) {
  if (!scope) return 'all';
  return Object.hasOwn(ACCOUNT_VIEWS, view) ? ACCOUNT_VIEWS[view] : 'refuse';
}

// --- reports ---------------------------------------------------------------------
// Report kinds about one farm that still carry the whole account's figures (the executive
// summary: the buyer's whole portfolio). Refused to a limited person.
const WHOLE_ACCOUNT_KINDS = new Set(['executive-monthly']);

// Where a new report (or schedule) belongs. reportScope: 'farm' | 'account'.
// → { wholeAccount, supplierId } | { refused }
//   wholeAccount: holds the whole account's figures; never shown to a limited person.
//   supplierId: an account report covering one supplier's part.
export function reportPlacement({ scope, reportScope, kind }) {
  const whole = reportScope === 'account' || WHOLE_ACCOUNT_KINDS.has(kind);
  if (!scope) return { wholeAccount: whole, supplierId: null };
  if (WHOLE_ACCOUNT_KINDS.has(kind)) return { refused: 'whole_account_only' };
  if (reportScope !== 'account') return { wholeAccount: false, supplierId: null };
  // An account report shows only their supplier's part, and only where ACCOUNT_VIEWS says a part reads true.
  if (accountView(`report.${kind}`, scope) !== 'part') return { refused: 'whole_account_only' };
  return { wholeAccount: false, supplierId: scope };
}

// An account report made by a limited person holds only their supplier's farms, and says
// so: in its title (also shown on shared links, so without the supplier's name), its
// summary (seen only inside the account) and first under "What is missing". Kinds listed
// here are not about the account's farms at all (a land report is about an outline someone
// drew) and are left as they are. made: { title, summary, body } → the same, labelled.
const NOT_ABOUT_FARMS = new Set(['land']);
export const PART_NOTE = "This report covers only one supplier's farms, not every farm in the account.";
export function labelPart(made, kind, supplierName) {
  if (NOT_ABOUT_FARMS.has(kind)) return made;
  const body = made.body && typeof made.body === 'object' && !Array.isArray(made.body)
    ? { ...made.body, missing: [PART_NOTE, ...(Array.isArray(made.body.missing) ? made.body.missing : [])] } : made.body;
  return { ...made, body, title: `${made.title}: one supplier's farms only`,
    summary: `Only ${supplierName ? `${supplierName}'s` : "one supplier's"} farms. ${made.summary ?? ''}`.trim() };
}

// Can a person limited to `personScope` (null: whole account) read this report?
// report: { wholeAccount, supplierId } where supplierId is the farm's supplier for a farm
// report and the report's own for an account report. The SQL twins of this rule are the
// report policy in 380 and the recipient filters in report-schedule.mjs and alert-emails.mjs.
export const personSees = (personScope, report) =>
  !personScope || (!report.wholeAccount && !!report.supplierId && report.supplierId.toLowerCase() === personScope.toLowerCase());
