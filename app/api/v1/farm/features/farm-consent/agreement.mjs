// =============================================================================
// farm-consent/agreement.mjs: the words a farm's owner agrees to. DRAFT.
// -----------------------------------------------------------------------------
// One agreement per farm covers everything (owner, 2026-12-23): measuring the farm,
// results made from it, model training and regional totals. The same text is in
// docs/features/farm-consent.md, where the owner reviews it; a unit test checks that
// the two agree. The owner approved the wording as final on 2026-12-26, so `draft` is
// false and the screen no longer says the wording is not final.
//
// Changing the meaning of the text needs a new version (CONSENT_VERSION in
// _rf2/shared.mjs), so an old agreement is never read as agreeing to new words.
// =============================================================================

import { CONSENT_VERSION } from '../_rf2/shared.mjs';

export const AGREEMENT = Object.freeze({
  version: CONSENT_VERSION,
  draft: false,
  title: 'Using your farm\'s own records',
  paragraphs: Object.freeze([
    'This agreement is about the records that come from your own farm: water meter readings, soil probe readings, and other instrument records you bring in. Pictures from public satellites do not need it.',
    'By agreeing, you let Report.Farm do four things with those records. One: measure your farm with them, and show you the results. Two: keep the results we make from them, such as watering summaries and checks on your sensors, and show them to the people in your account. Three: use them, with your farm\'s name and location removed, to test and improve the methods and models behind Report.Farm. Four: add them into totals for a whole region, where no single farm can be picked out.',
    'We do not sell your records. We do not show them to other customers. Regional totals leave out any group too small to hide a single farm.',
    'Only an owner of the account can agree, and any owner can withdraw the agreement at any time on this page. When it is withdrawn, we stop using your records for anything new straight away. Results already shown to you stay in your account. Records already folded into regional totals or into a tested model cannot be pulled back out of them.',
    'We keep a record of who agreed or withdrew, and when.',
  ]),
});
