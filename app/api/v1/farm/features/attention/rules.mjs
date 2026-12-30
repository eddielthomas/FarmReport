// =============================================================================
// attention/rules.mjs: how much attention a field and a farm need.
// -----------------------------------------------------------------------------
// Pure: no database, no clock, no network. It reads four kinds of fact we hold:
//
//   open crop alerts          two clear passes agreed, under the field's own rule
//   open weather warnings     from the forecast
//   how far greenness fell    the newest trusted reading against the highest trusted
//                             reading of the five weeks before it
//   how old the newest clear reading is
//
// The answer is a level in words and the reasons in words. It is not a risk score, a
// yield forecast or a sum of money, and no number stands for the whole.
// =============================================================================

// What to look at first.
export const LEVELS = ['needs_attention', 'watch', 'no_recent_reading', 'steady'];
export const WORDS = { needs_attention: 'Needs attention', watch: 'Watch', no_recent_reading: 'No recent reading', steady: 'Steady' };

// Starting points, not field-tested values. They are the alert rules' own numbers
// (farm/change-rules.mjs), so this page and the alerts say the same thing.
export const LIMITS = {
  watchDrop: 0.10,    // the smallest fall we count: the "small" alert level
  bigDrop: 0.25,      // the "big" alert level
  backDays: 35,       // "where the field was": the five weeks before the newest reading
  staleDays: 21,      // older than this, a reading is no longer news
  windowDays: 120,    // how far back readings are read at all
};
export const CROP_KINDS = ['greenness-drop', 'below-minimum'];
export const WEATHER_KINDS = ['frost', 'heat', 'wind', 'rain'];
const MAX_FIELDS_NAMED = 5;   // on one farm, before "and N more"

const EPS = 1e-9;
const days = (a, b) => (Date.parse(b) - Date.parse(a)) / 86_400_000;
const day = (iso) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const n2 = (v) => v.toFixed(2);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const clean = (s) => String(s ?? '').trim().replace(/[.\s]+$/, '') || 'An alert';
const rank = (level) => LEVELS.indexOf(level);
const worse = (a, b) => (a === null || rank(b) < rank(a) ? b : a);
const point = (r) => (r ? { date: r.date, value: r.value } : null);

// checked: ONE field's readings, oldest first, from checkSeries().
// → { latest, before, pending }, each { date, value } or null:
//   latest   the newest reading we trust
//   before   the highest trusted reading in the five weeks before it
//   pending  the newest pass, when it is a sharp drop no second pass has confirmed yet
export function readingFacts(checked) {
  const trusted = checked.filter((r) => r.status === 'ok');
  const latest = trusted.at(-1) ?? null;
  let before = null;
  for (const r of trusted.slice(0, -1)) {
    if (days(r.date, latest.date) <= LIMITS.backDays && (!before || r.value > before.value)) before = r;
  }
  const last = checked.at(-1);
  return { latest: point(latest), before: point(before), pending: last?.status === 'unconfirmed' ? point(last) : null };
}

// What an open crop alert measured, when its record holds the numbers.
function alertFacts(e) {
  const from = num(e?.before?.value); const a = num(e?.first?.value); const b = num(e?.second?.value);
  if (from === null || a === null || b === null) return null;
  const to = Math.max(a, b);   // the milder of the two passes, as the alert rule counts it
  return { from, to, fell: from - to, minimum: e.kind === 'below-minimum' ? num(e.threshold) : null };
}

// Why no alert speaks for a big fall, when the customer told us so: the field's alerts
// are switched off, it was set to stay quiet over the fall, or an alert for it was closed
// after the fall began. → the reason in words, or null when none of these holds.
//   rule: { off, quietUntil: 'YYYY-MM-DD' | null }   closedAt: the newest closed crop alert
export function heldBack({ rule, closedAt } = {}, since) {
  const from = Date.parse(since);
  if (rule?.off) return 'Alerts are switched off for this field.';
  if (rule?.quietUntil && Date.parse(`${rule.quietUntil}T23:59:59Z`) >= from) return `This field was set to stay quiet until ${day(`${rule.quietUntil}T12:00:00Z`)}.`;
  if (closedAt && Date.parse(closedAt) >= from) return `An alert for it was closed on ${day(closedAt)}.`;
  return null;
}

// One field.
//   f: { latest, before, pending, alerts: [{ title, raised, evidence }], rule, closedAt }
//     alerts: open crop alerts on it; rule and closedAt: see heldBack()
//   alertsOn: change alerts can speak for this field.
//   cropOn: the customer has greenness readings for this farm at all.
// A confirmed fall of bigDrop or more needs attention by itself, unless the customer told
// us to hold back on that field (heldBack). With alerts on and no such reason, the alert
// check has most likely not reached the newest pass yet, and we say only that no alert
// has been raised. A smaller fall is one to watch.
// → { level, reasons, drop }. drop is how far greenness fell, null when it cannot be told.
export function fieldLevel(f, { now, alertsOn = false, cropOn = true }) {
  const alerts = f.alerts ?? [];
  const reasons = []; let level = 'steady'; let drop = null;
  const seen = f.pending ?? f.latest ?? null;                 // the newest clear pass, trusted or not
  const age = seen ? Math.max(0, Math.floor(days(seen.date, now))) : null;
  const recent = age !== null && age <= LIMITS.staleDays;
  const fresh = !!f.latest && days(f.latest.date, now) <= LIMITS.staleDays;
  const fell = fresh && f.before ? f.before.value - f.latest.value : null;   // below zero: it rose

  for (const a of alerts) {
    level = 'needs_attention';
    const x = alertFacts(a.evidence);
    if (x) drop = Math.max(drop ?? 0, x.fell);
    const since = `Open alert since ${day(a.raised)}`;
    reasons.push(!x ? `${since}: ${clean(a.title)}.`
      : x.minimum !== null ? `${since}: greenness fell to ${n2(x.to)}, below your minimum of ${n2(x.minimum)}. Two clear passes agree.`
      : `${since}: greenness fell ${n2(x.fell)}, from ${n2(x.from)} to ${n2(x.to)}. Two clear passes agree.`);
  }

  // The alert already tells of its own fall; do not say it twice.
  if (!alerts.length && fell !== null) {
    drop = Math.max(0, fell);
    if (fell >= LIMITS.watchDrop - EPS) {
      const big = fell >= LIMITS.bigDrop - EPS;
      const held = big && alertsOn ? heldBack(f, f.before.date) : null;
      level = worse(level, big && !held ? 'needs_attention' : 'watch');
      reasons.push(`Greenness fell ${n2(fell)}, from ${n2(f.before.value)} on ${day(f.before.date)} to ${n2(f.latest.value)} on ${day(f.latest.date)}.`
        + (!alertsOn ? '' : held ? ` ${held}` : big ? ' No alert has been raised for it yet.' : ' No alert is open for it.'));
    }
  }

  if (f.pending && recent) {
    level = worse(level, 'watch');
    reasons.push(`The pass on ${day(f.pending.date)} shows a sharp drop${f.latest ? `, from ${n2(f.latest.value)} to ${n2(f.pending.value)}` : ''}. It is not counted until a second clear pass agrees.`);
  }

  if (!seen) reasons.push(cropOn ? `No clear satellite reading in the last ${LIMITS.windowDays} days.` : 'Greenness readings are not available for this farm.');
  else if (!recent) reasons.push(`The newest clear reading is ${age} days old (${day(seen.date)}).`);

  if (level === 'steady') {
    if (!recent) level = 'no_recent_reading';
    else if (fell === null) {
      // One reading says where a field is, not whether it moved. We do not call that steady.
      level = 'no_recent_reading';
      reasons.push(`Greenness was ${n2(f.latest.value)} on ${day(f.latest.date)}. There is no other clear reading in the five weeks before it to compare it with.`);
    } else {
      reasons.push(`Greenness was ${n2(f.latest.value)} on ${day(f.latest.date)}. `
        + (fell < 0.005 ? 'No clear pass in the five weeks before was higher.'
          : `That is ${n2(fell)} below its highest in the five weeks before, less than the ${n2(LIMITS.watchDrop)} we count as a fall.`));
    }
  }
  return { level, reasons, drop: drop === null ? null : Number(drop.toFixed(3)) };
}

// Most pressing first: by level, then the larger fall, then by name.
export function byUrgency(a, b) {
  return rank(a.level) - rank(b.level) || (b.drop ?? -1) - (a.drop ?? -1)
    || String(a.farm ?? '').localeCompare(String(b.farm ?? '')) || String(a.name).localeCompare(String(b.name));
}

// A weather warning in words that stay true when read later. The alert's own title says
// "tomorrow" or a weekday, and a report is stored whole, so the days are given as dates,
// in the farm's own time zone when we know it (tz), otherwise in UTC and said so.
//   a: { category, title, evidence: { start, end }, tz }
export function warningText(a) {
  const head = clean(String(a.title ?? '').split(',')[0]);
  const s = Date.parse(a.evidence?.start ?? ''); const e = Date.parse(a.evidence?.end ?? '');
  if (!Number.isFinite(s)) return head;
  let zone = a.tz || 'UTC';
  try { new Intl.DateTimeFormat('en-US', { timeZone: zone }); } catch { zone = 'UTC'; }
  const on = (t) => new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: zone });
  // A rain warning is about the 24 hours from its start; the others end an hour after their last hour.
  const first = on(s); const last = a.category === 'rain' || !Number.isFinite(e) || e <= s ? first : on(e - 3_600_000);
  return `${head} for ${first === last ? first : `${first} to ${last}`}${zone === 'UTC' ? ' (UTC)' : ''}`;
}

// One farm, from its fields and what applies to the whole of it.
//   fields: [{ name, level, reasons, drop }] from fieldLevel()
//   alerts: open alerts not tied to a field: [{ category, severity, title, raised, ends, evidence, tz }]
// → { level, reasons, wide, drop, warnings }. `wide` is the part of the reasons about the
// whole farm, `warnings` how many weather warnings were counted, and `drop` the largest
// fall among its fields (null when none can be told).
export function farmLevel({ fields, alerts = [], cropOn = true }, { now }) {
  let level = null; const wide = []; let warnings = 0;
  for (const a of alerts) {
    if (WEATHER_KINDS.includes(a.category)) {
      // A warning whose time has passed is only waiting for the next forecast to close it.
      if (a.ends && Date.parse(a.ends) < Date.parse(now)) continue;
      warnings++;
      level = worse(level, a.severity === 'high' ? 'needs_attention' : 'watch');
      wide.push(`${a.severity === 'high' ? 'Serious weather warning' : 'Weather warning'}: ${warningText(a)}.`);
    } else {
      level = 'needs_attention';
      wide.push(`Open alert since ${day(a.raised)}: ${clean(a.title)}.`);
    }
  }
  const reasons = [...wide];
  const flagged = fields.filter((f) => f.level === 'needs_attention' || f.level === 'watch').sort(byUrgency);
  for (const f of flagged) level = worse(level, f.level);
  for (const f of flagged.slice(0, MAX_FIELDS_NAMED)) reasons.push(`${f.name}: ${f.reasons.join(' ')}`);
  const more = flagged.length - MAX_FIELDS_NAMED;
  if (more > 0) reasons.push(`And ${more} more ${more === 1 ? 'field' : 'fields'}.`);

  const steady = fields.filter((f) => f.level === 'steady').length;
  const blind = fields.length - flagged.length - steady;
  if (level !== null) {
    if (blind && cropOn) reasons.push(`${blind} ${blind === 1 ? 'other field has' : 'other fields have'} no recent reading.`);
  } else if (!cropOn) {
    level = 'no_recent_reading'; reasons.push('Greenness readings are not available for this farm.');
  } else if (!fields.length) {
    level = 'no_recent_reading'; reasons.push('No fields are drawn on this farm yet, so nothing is measured.');
  } else if (!steady) {
    level = 'no_recent_reading';
    reasons.push(fields.length === 1 ? `${fields[0].name}: ${fields[0].reasons.join(' ')}` : `None of its ${fields.length} fields has a clear reading recent enough to compare.`);
  } else {
    level = 'steady';
    reasons.push(fields.length === 1 ? `${fields[0].name}: ${fields[0].reasons.join(' ')}`
      : `${steady === fields.length ? `All ${steady}` : `${steady} of ${fields.length}`} fields have a recent clear reading, and none fell by ${n2(LIMITS.watchDrop)} or more.`
        + (blind ? ` ${blind} ${blind === 1 ? 'has' : 'have'} no recent reading.` : ''));
  }
  // The largest fall among its fields, where one can be told at all.
  const falls = fields.map((f) => f.drop).filter((d) => d !== null);
  return { level, reasons, wide, warnings, drop: falls.length ? Math.max(...falls) : null };
}

// One farm's stored facts → its level and each field's own.
//   farm: { cropOn, alertsOn, fields: [{ name, acres, readings, alerts, rule, closedAt }], alerts }
//   readings: that field's, oldest first, from checkSeries()
export function assess(farm, now) {
  const fields = farm.fields.map((f) => {
    const facts = readingFacts(f.readings ?? []);
    return { name: f.name, acres: f.acres ?? null, latest: facts.latest, alerts: (f.alerts ?? []).length,
      ...fieldLevel({ ...facts, alerts: f.alerts ?? [], rule: f.rule ?? null, closedAt: f.closedAt ?? null }, { now, alertsOn: !!farm.alertsOn, cropOn: !!farm.cropOn }) };
  });
  return { fields, ...farmLevel({ fields, alerts: farm.alerts ?? [], cropOn: !!farm.cropOn }, { now }) };
}

// How many at each level. Every level is there, so nothing reads as missing.
export const tally = (items) => Object.fromEntries(LEVELS.map((l) => [l, items.filter((x) => x.level === l).length]));

// Groups with the most to look at first; the one for farms in no group goes last among equals.
export function byCounts(a, b) {
  for (const l of LEVELS.slice(0, 3)) if (a.counts[l] !== b.counts[l]) return b.counts[l] - a.counts[l];
  return (a.id === null) - (b.id === null) || String(a.name ?? '').localeCompare(String(b.name ?? ''));
}

// Farms counted by level inside each group (a supplier, a sourcing region).
//   groups: [{ id, name, … }]   idOf: (farm) → its group's id or null
// A farm in no listed group is counted under id null, a row that is there only when used.
export function rollUp(farms, groups, idOf) {
  const rows = new Map(groups.map((g) => [g.id, { ...g, members: [] }]));
  const loose = { id: null, name: null, members: [] };
  for (const f of farms) (rows.get(idOf(f)) ?? loose).members.push(f);
  return [...rows.values(), ...(loose.members.length ? [loose] : [])]
    .map(({ members, ...g }) => ({ ...g, farms: members.length, counts: tally(members) })).sort(byCounts);
}

// What the levels could not take into account, in words.
//   farms: [{ cropOn, alertsOn, weatherOn }]
//   inactive: how many of the account's farms are not active, and so not looked at
export function gaps(farms, { capped = false, limit = 0, inactive = 0 } = {}) {
  const out = []; const all = farms.length;
  const where = (n) => (n === all ? 'on this account' : `for ${n} of ${all} farms`);
  const count = (test) => farms.filter(test).length;
  let n;
  if ((n = count((f) => !f.cropOn))) out.push(`Greenness readings are not available ${where(n)}, so fields there show no reading.`);
  if ((n = count((f) => f.cropOn && !f.alertsOn))) out.push(`Crop alerts are not available ${where(n)}, so none are counted there. A fall in greenness still counts by its size.`);
  if ((n = count((f) => !f.weatherOn))) out.push(`Weather warnings are not available ${where(n)}, so none are counted there.`);
  if (inactive > 0) out.push(`${inactive} ${inactive === 1 ? 'farm is' : 'farms are'} not active (paused or archived) and not counted.`);
  if (capped) out.push(`Only the first ${limit} farms were looked at.`);
  return out;
}

// The rule in a few lines, kept with every report so it still explains itself later.
export const METHOD = [
  `Needs attention: an open crop alert, a serious weather warning, or a confirmed fall in greenness of ${n2(LIMITS.bigDrop)} or more with no open alert.`,
  `Watch: a weather warning; a fall in greenness of ${n2(LIMITS.watchDrop)} or more with no open alert; a fall of ${n2(LIMITS.bigDrop)} or more on a field whose alerts are switched off, that was set to stay quiet, or whose alert for it was closed; or a sharp drop on the newest pass that a second clear pass has not confirmed yet.`,
  `No recent reading: no clear satellite pass in the last ${LIMITS.staleDays} days, or only one, so there is nothing to compare.`,
  'Steady: a recent clear reading, and none of the above.',
  `A fall is the newest trusted reading against the highest trusted reading in the ${LIMITS.backDays} days before it. Greenness (NDVI) runs from 0 to 1.`,
  'These limits are starting points. They have not been checked against what happened on real farms.',
];
