// =============================================================================
// regional-intel/agreement.mjs: the words a farm's owner says yes to. Approved (r1).
// -----------------------------------------------------------------------------
// This is NOT the data agreement (farm-consent v1) and is never read as covering it, or
// as being covered by it. That agreement says "We do not show them to other customers";
// regional trends are shown to other organizations, so they need their own yes.
//
// The owner approved these words as written on 2026-12-29. The draft was version
// 'r1-draft'; the approved words are 'r1' with `draft` false. Only a yes to the current
// version counts, so a yes given to the draft never counts as a yes to these words: it
// reads as "outdated" and its numbers are swept away (test: regional-intel). The same text
// is in docs/features/regional-intel.md; a unit test checks that the two agree. Changing the
// meaning of the text needs a new version again.
// =============================================================================

export const SHARE_VERSION = 'r1';
// The draft these words replaced. A yes to it is never a yes to the current words.
export const DRAFT_VERSIONS = Object.freeze(['r1-draft']);

export const AGREEMENT = Object.freeze({
  version: SHARE_VERSION,
  draft: false,
  title: 'Adding this farm to regional trends',
  paragraphs: Object.freeze([
    'This is separate from your data agreement. It is about one thing: adding numbers from this farm into trends for a whole area, such as a county, an irrigation district or a cooperative. Report.Farm shows those trends to other organizations that pay for this view, such as irrigation districts and cooperatives.',
    'If you say yes, each month we work out a few numbers for each crop and growth stage you have set for this farm\'s zones: how green the crop looked in satellite pictures and, if you have also given the data agreement and brought in meter and probe records, how many waterings your probes could check, how many of those showed the soil getting wetter, and how many inches of water you applied where you have checked the wetted area. We add them to the same numbers from other farms in the area.',
    'Other organizations see only results for groups of farms: the middle value, the range the middle half of farms fall in, and a rough count such as "10 to 19 farms". They never see your farm\'s name, where it is, its own numbers, or which farms are in a group. We show a group only when it has at least 5 farms from at least 3 different customers, and no one customer has more than half of its farms or more than half of its acres. Numbers are rounded.',
    'Only readings from the moment you say yes onward are used. You can stop at any time on this page. When you stop, we remove this farm\'s numbers straight away, and the farm is left out of every result worked out from then on. Results other organizations looked at before you stopped cannot be taken back from them.',
    'Only an owner of the account can say yes or stop. Report.Farm staff can stop it for you if you ask. We keep a record of who said yes or stopped, and when.',
  ]),
});
