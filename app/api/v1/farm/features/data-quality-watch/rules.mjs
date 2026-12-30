// =============================================================================
// data-quality-watch/rules.mjs: instrument faults for whoever looks after the instruments.
// -----------------------------------------------------------------------------
// RF2 board combination 11: "Expected cadence, stuck probes, clock drift, meter rollover,
// missing scenes. Route telemetry faults to technicians instead of farmer alarm queues."
// So these are a list to work through, never alerts or emails.
//
// For each instrument, from its own readings:
//   cadence           the median gap between consecutive readings (needs 3 or more)
//   missing_interval  a gap longer than 3 cadences and at least an hour more than one
//   failed_readings   readings kept with no value (blank, not a number, out of range, logger-flagged)
//   stopped           nothing for 3 cadences, and at least a day, before the end of the period
//   stuck             a probe giving the same value 12 or more readings running, over 24 hours or more
//   meter_reset       a register meter that went down: reset, rollover or replaced
//   clock_ahead       a reading stamped more than 10 minutes after it was brought in
//   clock_drift       readings sliding against their own schedule: the typical offset within the
//                     cadence moves by more than 2 minutes or a tenth of the cadence between the
//                     first and last quarter of the period (only for cadences of a day or less)
// Every number above is a PROVISIONAL setting chosen for this first version, not fitted to any
// instrument; change them here. A flag says what the records show, not what broke.
// Pure.
// =============================================================================

export const MIN = 60_000;
export const H = 60 * MIN;
export const DAY = 24 * H;
export const SETTINGS = Object.freeze({
  gapCadences: 3, gapExtra: H, stoppedCadences: 3, stoppedAtLeast: DAY,
  stuckReadings: 12, stuckSpan: DAY, stuckTolerance: 1e-6,
  aheadBy: 10 * MIN, driftAtLeast: 2 * MIN, driftShare: 0.1, driftMaxCadence: DAY,
});
const LISTED = 20;   // the first so many of each kind are listed; all are counted

const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const iso = (ms) => new Date(ms).toISOString();
const good = (r) => r.ok && r.v !== null;
const mins = (ms) => Math.round(ms / MIN);

export function cadence(readings) {
  if (readings.length < 3) return null;
  const gaps = [];
  for (let i = 1; i < readings.length; i++) { const g = readings[i].t - readings[i - 1].t; if (g > 0) gaps.push(g); }
  return median(gaps);
}

// Logging steps loggers use, in minutes. A cadence within 10% of one is taken as that step;
// otherwise it is rounded to the minute.
const STEPS = [1, 2, 5, 10, 15, 20, 30, 60, 120, 180, 240, 360, 720, 1440];
export function schedule(c) {
  const step = STEPS.map((m) => m * MIN).sort((a, b) => Math.abs(a - c) - Math.abs(b - c))[0];
  return Math.abs(step - c) <= 0.1 * step ? step : Math.max(MIN, Math.round(c / MIN) * MIN);
}

// The offset of a reading within its schedule, on a circle of one cadence.
const circular = (a, b, c) => { const d = Math.abs(a - b) % c; return Math.min(d, c - d); };

// One instrument's readings (by time) → its issues.
// inst: { kind, mode }; readings: [{ t, v, ok, importedAt }]; end: end of the period (ms).
export function check(inst, readings, end) {
  const S = SETTINGS;
  const issues = [];
  const c = cadence(readings);
  const add = (code, extra) => issues.push({ code, ...extra });
  if (!readings.length) return { cadence_min: null, issues: [{ code: 'no_readings', count: 0 }] };

  const failed = readings.filter((r) => !good(r));
  if (failed.length) add('failed_readings', { count: failed.length, of: readings.length, since: iso(failed[0].t), until: iso(failed.at(-1).t) });

  if (c !== null) {
    const limit = Math.max(S.gapCadences * c, c + S.gapExtra);
    const gaps = [];
    for (let i = 1; i < readings.length; i++) {
      const g = readings[i].t - readings[i - 1].t;
      if (g > limit) gaps.push({ from: iso(readings[i - 1].t), to: iso(readings[i].t), missed: Math.max(1, Math.round(g / c) - 1) });
    }
    if (gaps.length) add('missing_interval', { count: gaps.length, missed: gaps.reduce((s, g) => s + g.missed, 0), gaps: gaps.slice(0, LISTED) });
    const last = readings.at(-1).t;
    if (end - last > Math.max(S.stoppedCadences * c, S.stoppedAtLeast)) add('stopped', { since: iso(last) });
  } else add('too_few_readings', { count: readings.length });

  if (inst.kind === 'probe_theta') {
    const runs = [];
    let i = 0;
    const ok = readings.filter(good);
    while (i < ok.length) {
      let j = i;
      while (j + 1 < ok.length && Math.abs(ok[j + 1].v - ok[i].v) <= S.stuckTolerance) j++;
      if (j - i + 1 >= S.stuckReadings && ok[j].t - ok[i].t >= S.stuckSpan) runs.push({ from: iso(ok[i].t), to: iso(ok[j].t), readings: j - i + 1, value: ok[i].v });
      i = j + 1;
    }
    if (runs.length) add('stuck', { count: runs.length, runs: runs.slice(0, LISTED) });
  }

  if (inst.kind === 'meter_litres' && inst.mode === 'total') {
    const resets = [];
    let prev = null;
    for (const r of readings) {
      if (!good(r)) continue;
      if (prev && r.v < prev.v) resets.push({ at: iso(r.t), before: prev.v, after: r.v });
      prev = r;
    }
    if (resets.length) add('meter_reset', { count: resets.length, resets: resets.slice(0, LISTED) });
  }

  const ahead = readings.filter((r) => r.importedAt !== null && r.importedAt !== undefined && r.t > r.importedAt + S.aheadBy);
  if (ahead.length) add('clock_ahead', { count: ahead.length, first: iso(ahead[0].t), by_min: mins(ahead.reduce((m, r) => Math.max(m, r.t - r.importedAt), -Infinity)) });

  if (c !== null && c <= S.driftMaxCadence && readings.length >= 12) {
    // Against the schedule a logger keeps (the usual logging step nearest the cadence, on the
    // clock), not against the median gap, which a drifting clock stretches too.
    const n = schedule(c);
    const q = Math.floor(readings.length / 4);
    const phase = (r) => ((r.t % n) + n) % n;
    const firstQ = readings.slice(0, q).map(phase);
    const lastQ = readings.slice(-q).map(phase);
    // Medians on a circle: turn it so the first quarter's typical offset sits in the middle.
    const pivot = median(firstQ);
    const turn = (p) => (((p - pivot + n / 2) % n) + n) % n;
    const drift = circular(median(firstQ.map(turn)), median(lastQ.map(turn)), n);
    if (drift > Math.max(S.driftAtLeast, S.driftShare * n)) add('clock_drift', { by_min: mins(drift), cadence_min: mins(n) });
  }
  return { cadence_min: c === null ? null : Math.round((c / MIN) * 10) / 10, issues };
}

// Plain words for the person who fixes it, and what to look at first.
export const WORDS = Object.freeze({
  no_readings: { title: 'No readings in this period', check: 'Check the logger is on and its records are being brought in.' },
  too_few_readings: { title: 'Too few readings to check', check: 'Bring in a longer record to check its schedule.' },
  failed_readings: { title: 'Failed readings', check: 'Check the sensor and its cable. Failed readings are kept empty, never as zero.' },
  missing_interval: { title: 'Readings missing', check: 'Check the logger\'s power and memory for these gaps, and whether a file was left out.' },
  stopped: { title: 'Stopped reporting', check: 'Check the logger and its battery, or bring in the newer records.' },
  stuck: { title: 'Probe stuck on one value', check: 'Check the probe is in contact with the soil and its cable is sound.' },
  meter_reset: { title: 'Meter went backwards', check: 'Check for a reset, a rollover or a replaced meter. Water in that interval is counted as unknown.' },
  clock_ahead: { title: 'Clock ahead', check: 'Set the logger\'s clock. Readings stamped in the future cannot be lined up with others.' },
  clock_drift: { title: 'Clock drifting', check: 'Set the logger\'s clock and check its time source. Probe responses are timed against the meter.' },
});
