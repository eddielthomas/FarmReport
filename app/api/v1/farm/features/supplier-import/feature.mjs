// =============================================================================
// supplier-import: many suppliers and farms from one file.
// -----------------------------------------------------------------------------
//   POST /farm/supplier-import/check    what the file would add, row by row. Changes nothing.
//   POST /farm/supplier-import/commit   adds every row, or nothing at all.
//
// Both take { text }: the whole file as text, a CSV or a GeoJSON FeatureCollection,
// up to 500 rows and 2 MB.
//
//   rules.mjs      reads the file and decides what it can without the database
//   store.mjs      the SQL
//   handlers.mjs   the two steps
//
// The import only adds. It never changes a farm, supplier or region already in the
// account. Plan limits are the single-farm form's own check, overLimit and refuseLimit
// from platform/catalogue.mjs. The kit does not offer them; this feature's task names
// them as the one allowed import from outside the kit, so the limits cannot drift from
// the form's. If the kit re-exports them, import them from there instead.
// =============================================================================

import * as kit from '../../kit.mjs';
import { overLimit, refuseLimit } from '../../../platform/catalogue.mjs';
import * as store from './store.mjs';
import { handlers } from './handlers.mjs';

const CAPABILITY = 'buyer-portfolio';
const steps = handlers({ kit, store, overLimit, refuseLimit });
// Adding suppliers is for people who see the whole account (docs/core/suppliers.md).
const wholeAccount = (step) => (req, res, params) => (kit.scopeOf(req)
  ? kit.send(res, 403, { success: false, error: 'whole_account_only' }) : step(req, res, params));
const check = wholeAccount(steps.check);
const commit = wholeAccount(steps.commit);

export default {
  name: 'supplier-import',
  routes: [
    // Neither is `reading`: a check is only the first half of adding farms.
    { method: 'POST', path: '/farm/supplier-import/check', capability: CAPABILITY, needs: 'setup', handler: check },
    { method: 'POST', path: '/farm/supplier-import/commit', capability: CAPABILITY, needs: 'setup', handler: commit },
  ],
};
