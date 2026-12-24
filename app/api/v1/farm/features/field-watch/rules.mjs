// =============================================================================
// field-watch/rules.mjs: the newest qualified greenness reading of a zone, and its history.
// -----------------------------------------------------------------------------
// Pure: no database, no clock (the caller passes `now`). Readings come from the kit's
// cropHealthByZone, already checked by checkSeries and already cut to the customer's plan.
//
// "Qualified" means: status 'ok' (checkSeries believes it) and a value inside -1..1.
// An 'unconfirmed' or 'rejected' reading, or one with no value, is never shown as the
// newest reading; it is counted as set aside, so the screen can say so.
//
// Passes are irregular: clouds, the satellite's own revisit, and readings set aside all
// leave gaps. Each history row carries the days since the previous qualified reading,
// and gaps longer than LONG_GAP_DAYS are listed in words. Nothing is filled in.
//
// The numbers below are provisional triage settings (RF2 directive, 2026-12-23), chosen
// to agree with the platform's own: LONG_GAP_DAYS matches CONFIRM_DAYS in crop-series.mjs,
// STALE_DAYS matches STALE_DAYS in change-rules.mjs. They are not field-tested.
// =============================================================================

import { finding, unavailable } from '../_rf2/shared.mjs';

export const LONG_GAP_DAYS = 20;   // provisional: a gap this long between qualified readings is called out
export const STALE_DAYS = 21;      // provisional: a newest reading older than this is said to be old
export const MAX_HISTORY = 500;    // history rows returned for one zone at most (newest kept)
export const LIST_HISTORY = 12;    // history rows in the farm list, per zone

const DAY = 86_400_000;
const ymd = (iso) => new Date(iso).toISOString().slice(0, 10);
const dayNo = (iso) => Math.floor(Date.parse(iso) / DAY);
const r3 = (v) => Math.round(v * 1000) / 1000;

export const qualified = (r) => r?.status === 'ok' && typeof r.value === 'number' && Number.isFinite(r.value)
  && r.value >= -1 && r.value <= 1;

// checked: one zone's readings from cropHealthByZone (oldest first, with status).
// → { count, first, latest, history, set_aside, pending, longest_gap_days, long_gaps, more }
//   history: oldest first, [{ date, day, value, low, high, gap_days }]; gap_days is null for the first.
export function watchZone(checked, { limit = MAX_HISTORY } = {}) {
  const rows = [...(checked ?? [])].sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
  const ok = rows.filter(qualified);
  const setAside = { unconfirmed: 0, rejected: 0, no_value: 0 };
  for (const r of rows) {
    if (qualified(r)) continue;
    if (r.status === 'unconfirmed') setAside.unconfirmed += 1;
    else if (r.status === 'rejected') setAside.rejected += 1;
    else setAside.no_value += 1;
  }
  const history = ok.map((r, i) => ({
    date: r.date, day: ymd(r.date), value: r3(r.value),
    low: typeof r.low === 'number' ? r3(r.low) : null, high: typeof r.high === 'number' ? r3(r.high) : null,
    gap_days: i === 0 ? null : dayNo(r.date) - dayNo(ok[i - 1].date),
  }));
  const longGaps = history.flatMap((h, i) => (h.gap_days !== null && h.gap_days > LONG_GAP_DAYS
    ? [{ from: history[i - 1].day, to: h.day, days: h.gap_days }] : []));
  const gaps = history.map((h) => h.gap_days).filter((g) => g !== null);
  const kept = history.slice(-Math.max(1, Math.min(MAX_HISTORY, limit)));
  // Held-back drops newer than the newest qualified reading: the ones the next clear pass
  // can still settle. Rejected readings are settled already; older held-back ones are not "newer".
  const newest = ok.at(-1) ? Date.parse(ok.at(-1).date) : null;
  const pending = rows.filter((r) => r.status === 'unconfirmed' && (newest === null || Date.parse(r.date) > newest)).length;
  return {
    count: ok.length,
    first: history[0]?.day ?? null,
    latest: history.at(-1) ?? null,
    history: kept,
    more: history.length > kept.length,
    set_aside: setAside,
    pending,
    longest_gap_days: gaps.length ? Math.max(...gaps) : null,
    long_gaps: longGaps,
  };
}

const say = (iso) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

// One zone's answer in the RF2 frame. stage: { stage, set_at } as the grower stored it, or null.
export function zoneAnswer(w, { now, stage = null }) {
  if (!w.latest) {
    const aside = w.set_aside.unconfirmed + w.set_aside.rejected + w.set_aside.no_value;
    return unavailable('no_data', aside ? { set_aside: w.set_aside } : {});
  }
  const age = Math.floor((Date.parse(now) - Date.parse(w.latest.date)) / DAY);
  const old = age > STALE_DAYS;
  const aside = w.set_aside.unconfirmed + w.set_aside.rejected;
  const alternatives = [
    'Greenness from above mixes crop, weeds and bare ground inside the zone outline.',
    'Haze or thin cloud the satellite mask missed can pull a reading down.',
  ];
  if (!stage) alternatives.push('No crop stage is stored for this zone, so the reading cannot be compared with what the crop should look like now.');
  return finding({
    observation: `Newest clear reading: greenness (NDVI) ${w.latest.value.toFixed(2)} on ${say(w.latest.date)}, `
      + `${w.count} clear ${w.count === 1 ? 'reading' : 'readings'} since ${say(w.history[0]?.date ?? w.latest.date)}.`,
    inference: null,   // FieldWatch shows readings; it draws no conclusion from them
    alternatives,
    observedAt: w.latest.date,
    support: {
      readings: w.count, set_aside: aside, no_value: w.set_aside.no_value,
      longest_gap_days: w.longest_gap_days, long_gaps: w.long_gaps.length,
    },
    nextCheck: old ? `The newest clear reading is ${age} days old. Wait for the next clear pass before relying on it.`
      : w.pending ? `${w.pending} newer ${w.pending === 1 ? 'reading was' : 'readings were'} set aside as possibly hazy. The next clear pass will settle ${w.pending === 1 ? 'it' : 'them'}.`
      : 'Compare with what you see in the field on your next visit.',
    provisional: true,
    source: 'Sentinel-2 greenness readings stored by crop health',
  });
}
