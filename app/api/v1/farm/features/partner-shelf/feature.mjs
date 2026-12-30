// =============================================================================
// partner-shelf: products and services from other companies, shown to the farms they fit.
// -----------------------------------------------------------------------------
//   GET    /farm/partner-shelf                          the offers that fit this customer's farms, each with why
//   POST   /farm/partner-shelf/offers/:offerId/click    counts one opening of a link
//   GET    /farm/partner-shelf/offers                   staff: the whole list, with counts
//   POST   /farm/partner-shelf/offers                   staff: add
//   PUT    /farm/partner-shelf/offers/:offerId          staff: change
//   DELETE /farm/partner-shelf/offers/:offerId          staff: remove
//
// Nothing here talks to a partner. A customer's facts are read to choose what to show
// to that customer, and go nowhere else. Opening a link adds one to a count that has
// no room for who opened it. What fits is decided in rules.mjs.
//
// The routes are listed here; what each does is in handlers.mjs.
// =============================================================================

import * as kit from '../../kit.mjs';
import { handlers } from './handlers.mjs';

const CAPABILITY = 'partner-shelf';
const { shelf, click, listAll, add, change, remove } = handlers(kit);

export default {
  name: 'partner-shelf',
  routes: [
    // Not `reading`: while the shelf is paused, customers are shown no offers at all.
    { method: 'GET', path: '/farm/partner-shelf', capability: CAPABILITY, needs: 'view', handler: shelf },
    { method: 'POST', path: '/farm/partner-shelf/offers/:offerId/click', capability: CAPABILITY, needs: 'view', handler: click },
    // Staff keep the list whatever the switch says, so it can be filled before it is on.
    { method: 'GET', path: '/farm/partner-shelf/offers', needs: 'operator', handler: listAll },
    { method: 'POST', path: '/farm/partner-shelf/offers', needs: 'operator', handler: add },
    { method: 'PUT', path: '/farm/partner-shelf/offers/:offerId', needs: 'operator', handler: change },
    { method: 'DELETE', path: '/farm/partner-shelf/offers/:offerId', needs: 'operator', handler: remove },
  ],
};
