// =============================================================================
// report-change/compare.mjs: what changed in each zone, and how sure that is.
// -----------------------------------------------------------------------------
// Pure: no database, no clock. It takes each zone's checked greenness readings
// (crop-series.mjs decides which can be trusted) and compares the newest trusted one
// with the trusted readings about a week and about a month before it.
//
//   compare()   the numbers, and the order zones are shown in
//   words()     the sentences people read
//   compose()   the report as it is stored
//
// Every number is a stored reading rounded to two places, or the difference of two of
// them. Where nothing is close enough to compare with, the answer is null, never zero.
// It measures change. It never says why.
//
// The four numbers below are starting points, not field-tested values. Where each came
// from is in docs/features/report-change.md.
// =============================================================================

export const WEEK = { days: 7, within: 3 };      // "about a week before": 4 to 10 days
export const MONTH = { days: 30, within: 10 };   // "about a month before": 20 to 40 days
export const STEADY = 0.05;     // a smaller difference is not called a change
export const AGREE_DAYS = 20;   // passes further apart than this do not back each other up
const TOP = 5;                  // zones named one by one in the summary
const EPS = 1e-9;
const DAY = 86_400_000;

const t = (iso) => Date.parse(iso);
const round = (v) => { const r = Number(v.toFixed(2)); return r === 0 ? 0 : r; };   // never -0
const point = (r) => ({ date: r.date, value: round(r.value) });

// Does a second clear pass show the same change? Only the trusted pass just before the
// latest one can, and only if it is later than the pass compared against. It must be
// within AGREE_DAYS and show at least half of the change, in the same direction.
// A newer pass that is still held back never counts: the platform does not trust it
// yet, so it cannot be the second clear pass (the report names it separately).
function backing(change, base, last, neighbours) {
  if (Math.abs(change) < STEADY - EPS) return 'steady';
  const agrees = (p) => {
    if (!p || Math.abs(t(p.date) - t(last.date)) > AGREE_DAYS * DAY) return false;
    const d = round(p.value) - round(base.value);
    return Math.sign(d) === Math.sign(change) && Math.abs(d) >= Math.abs(change) / 2 - EPS;
  };
  return neighbours.some(agrees) ? 'two' : 'one';
}

function one(zone, { start, end }) {
  const rows = zone.readings.filter((r) => t(r.date) <= t(end)).sort((a, b) => t(a.date) - t(b.date));
  const trusted = rows.filter((r) => r.status === 'ok');
  const last = trusted.at(-1) ?? null;
  const waiting = rows.at(-1)?.status === 'unconfirmed' ? rows.at(-1) : null;
  const seen = !!last && t(last.date) >= t(start);

  // The trusted pass closest to `span.days` before the latest one, if any is close enough.
  const against = (span) => {
    if (!seen) return null;
    let base = null;
    for (const r of trusted.slice(0, -1)) {
      const off = Math.abs((t(last.date) - t(r.date)) / DAY - span.days);
      if (off <= span.within + EPS && (!base || off <= base.off)) base = { r, off };
    }
    if (!base) return null;
    const change = round(round(last.value) - round(base.r.value));
    const before = trusted.at(-2);
    return { ...point(base.r), change, backing: backing(change, base.r, last, [t(before.date) > t(base.r.date) ? before : null]) };
  };

  const { readings: _, ...rest } = zone;
  return { ...rest, seen, latest: last ? point(last) : null, week: against(WEEK), month: against(MONTH), pending: waiting ? point(waiting) : null };
}

// Zones with a pass in the period first: by their change over about a week, biggest
// first; then those with no pass from a week before, by their change over about a month.
// Zones with nothing in the period come last, by name.
const size = (c) => (c ? Math.abs(c.change) : -1);
const order = (a, b) => (b.seen - a.seen) || (size(b.week) - size(a.week)) || (size(b.month) - size(a.month)) || a.name.localeCompare(b.name, 'en');

// zones: [{ name, readings }], readings as checkSeries() gives them: { date, value, status }.
// Anything else on a zone is carried through.
// → one entry per zone, in the order the report shows them:
//   { name, seen, latest, week, month, pending }
//   seen      a trusted pass lies inside the period
//   latest    { date, value } of the newest trusted pass up to `end`, or null
//   week, month   { date, value, change, backing: 'two' | 'one' | 'steady' }, or null when
//             there is no pass in the period or none close enough before it
//   pending   { date, value } when the newest pass is a sharp drop that no second pass has
//             confirmed yet. It is in none of the other numbers.
export function compare(zones, { start, end }) {
  return zones.map((z) => one(z, { start, end })).sort(order);
}

const n = (v) => v.toFixed(2);
const day = (iso, year = false) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' });
const count = (k) => `${k} ${k === 1 ? 'zone' : 'zones'}`;
const named = (list) => (list.length <= TOP ? list.map((z) => z.name).join(', ') : count(list.length));

// The words people read, from compare()'s answer. `from` is how far back readings were read.
// → { highlights, missing }
export function words(compared, { from }) {
  const seen = compared.filter((z) => z.seen);
  // The change over the shortest span we can measure.
  const head = (z) => (z.week ? { span: 'week', c: z.week } : z.month ? { span: 'month', c: z.month } : null);

  // The change worth a line: over about a week if it moved; otherwise over about a month,
  // so a month's change behind a steady week still reaches the summary and the email.
  const shown = (z) => (z.week && z.week.backing !== 'steady' ? { span: 'week', c: z.week }
    : z.month && z.month.backing !== 'steady' ? { span: 'month', c: z.month, steadyWeek: !!z.week } : null);

  const highlights = [];
  const moved = seen.filter(shown);
  for (const z of moved.slice(0, TOP)) {
    const { span, c, steadyWeek } = shown(z);
    highlights.push(`${z.name}: greenness ${c.change < 0 ? 'down' : 'up'} ${n(Math.abs(c.change))} in about a ${span}, from ${n(c.value)} on ${day(c.date)} to ${n(z.latest.value)} on ${day(z.latest.date)}. `
      + (c.backing === 'two' ? 'Two clear passes agree.' : 'One clear pass shows this so far.')
      + (steadyWeek ? ' Over about a week it held steady.' : ''));
  }
  if (moved.length > TOP) highlights.push(`${moved.length - TOP} more ${moved.length - TOP === 1 ? 'zone' : 'zones'} changed. The report lists them.`);
  for (const span of ['week', 'month']) {
    const steady = seen.filter((z) => !shown(z) && head(z)?.span === span).length;
    if (steady) highlights.push(`Greenness held steady over about a ${span} in ${count(steady)}.`);
  }
  const fresh = seen.filter((z) => !head(z));
  if (fresh.length) highlights.push(`A clear pass, but nothing close enough before it to compare with: ${named(fresh)}.`);
  const unseen = compared.filter((z) => !z.seen);
  if (unseen.length) highlights.push(`No clear satellite pass to compare in this period: ${named(unseen)}.`);
  const held = seen.filter((z) => z.pending);
  if (held.length) highlights.push(`The newest pass shows a sharp drop that is not counted until a second clear pass agrees: ${named(held)}.`);

  const missing = [];
  for (const z of unseen) {
    missing.push(z.pending
      ? `${z.name}: nothing to compare in this period. Its newest pass, on ${day(z.pending.date)}, shows a sharp drop, which is held back until a second clear pass agrees.${z.latest ? ` The last pass that counts was on ${day(z.latest.date)}.` : ''}`
      : z.latest ? `${z.name}: no clear satellite pass in this period. The last one was on ${day(z.latest.date)}.`
      : `${z.name}: no clear satellite pass since ${day(from, true)}.`);
  }
  for (const span of ['week', 'month']) {
    const none = seen.filter((z) => !z[span]);
    if (none.length) missing.push(`No clear pass from about a ${span} before, so no change over a ${span}: ${named(none)}.`);
  }
  return { highlights, missing };
}

// How the numbers were made, stored with the report so it reads the same next year.
export const METHOD = [
  `Each zone is measured at its latest clear satellite pass in the period. "About a week before" is the clear pass closest to ${WEEK.days} days earlier (${WEEK.days - WEEK.within} to ${WEEK.days + WEEK.within} days). "About a month before" is the one closest to ${MONTH.days} days earlier (${MONTH.days - MONTH.within} to ${MONTH.days + MONTH.within} days).`,
  `A difference under ${n(STEADY)} is called steady. Two passes a day apart can differ by about 0.02 with nothing changed on the ground.`,
  `"Two clear passes agree" means a second clear pass within ${AGREE_DAYS} days, one that counts, also shows at least half of the change. A newest pass that is still held back never counts as that second pass. "One clear pass shows this so far" means just that: only the latest pass shows it. Haze the cloud map missed can look the same, so wait for the next pass before relying on it.`,
  'A sharp drop on the newest pass is held back until a second clear pass agrees. Until then it is in none of these numbers.',
  'This report says that greenness changed, and by how much. It cannot say why. Growth, ripening, harvest, mowing, weather, pests and disease all change greenness, and from above they can look alike.',
];

// Zone names need not be unique. Where one repeats, each use gets a number, "North (1)",
// "North (2)", in the order the zones were made, so every line points at one zone. No ids.
export function distinct(names) {
  const total = new Map(); for (const x of names) total.set(x, (total.get(x) ?? 0) + 1);
  const taken = new Set(names.filter((x) => total.get(x) === 1)); const k = new Map();
  return names.map((x) => {
    if (total.get(x) === 1) return x;
    let label;
    do { k.set(x, (k.get(x) ?? 0) + 1); label = `${x} (${k.get(x)})`; } while (taken.has(label));
    taken.add(label); return label;
  });
}

const fix = (v, places) => (v === null || v === undefined ? null : Number(v.toFixed(places)));

// Arranges the report that is stored. Pure. farm, zones and crop are what the kit's
// farmOf(), zonesOf() and cropHealthByZone() give; `from` is how far back crop was read.
// → { title, summary, body }, or { empty: true } when no zone has a single reading.
// The body holds names and numbers only: no ids, since outsiders read it by link.
export function compose({ farm, zones, crop }, { start, end, from }) {
  if (!crop.some((z) => z.readings.length)) return { empty: true };
  const acres = new Map(zones.map((z) => [z.id, z.acres]));
  const names = distinct(crop.map((z) => z.name));
  const list = compare(crop.map((z, i) => ({
    name: names[i], acres: fix(acres.get(z.zone_id), 1), readings: z.readings,
    series: z.readings.map((r) => ({ date: r.date, value: fix(r.value, 3), status: r.status })),   // for the season chart
  })), { start, end });
  const { highlights, missing } = words(list, { from });
  const years = [...new Set(list.flatMap((z) => z.series.map((r) => r.date.slice(0, 4))))].sort();
  return {
    title: `Vegetation change: ${farm.name}`,
    summary: highlights.join(' '),
    body: {
      farm: { name: farm.name, crops: farm.crops ?? [], acres: fix(farm.acres, 0) },
      highlights, zones: list, method: METHOD, missing,
      // The last sentence is the notice Copernicus asks for when its data is passed on after
      // being changed (docs/features/report-change.md has the terms).
      sources: ['Greenness is the NDVI index from Sentinel-2 satellite images, averaged over each zone; higher means more green cover. '
        + 'It shows change, not its cause, and has not been checked against measurements on this farm. '
        + `Contains modified Copernicus Sentinel data ${years.join(', ')}.`],
    },
  };
}
