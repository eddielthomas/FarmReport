// Decides which crop-health readings can be trusted. Pure: no database, no clock.
//
// The image's own cloud map misses some haze, and haze pulls NDVI down. So a
// sudden drop is not believed until the next clear pass agrees with it.
//
//   ok           use it
//   unconfirmed  dropped, and no later pass yet says whether it was real
//   rejected     dropped, and the next pass bounced straight back
//
// DROP comes from the December 2026 probe: passes one day apart never differed by
// more than 0.021, and the known haze case fell by 0.22. Eight pairs is a small
// sample; revisit it once real farms are running.
export const DROP = 0.1;
export const CONFIRM_DAYS = 20;

const days = (a, b) => (Date.parse(b) - Date.parse(a)) / 86_400_000;

// readings: [{ date, value, … }] for ONE zone, any order → oldest first, each with `status`.
export function checkSeries(readings) {
  const rows = [...readings].sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
  let trusted = null;
  return rows.map((r, i) => {
    let status = 'ok';
    if (trusted && trusted.value - r.value > DROP) {
      const next = rows[i + 1];
      if (!next || days(r.date, next.date) > CONFIRM_DAYS) status = 'unconfirmed';
      else if (next.value - r.value > DROP) status = 'rejected';
    }
    if (status === 'ok') trusted = r;
    return { ...r, status };
  });
}

// The headline for one zone: newest trusted reading, and its change from the trusted
// reading closest to `backDays` earlier (none if nothing lies within half that span).
export function summarize(checked, backDays = 30) {
  const unconfirmed = checked.at(-1)?.status === 'unconfirmed';
  const ok = checked.filter((r) => r.status === 'ok');
  const latest = ok.at(-1) ?? null;
  let base = null;
  for (const r of ok.slice(0, -1)) {
    const off = Math.abs(days(r.date, latest.date) - backDays);
    if (off <= backDays / 2 && (!base || off < base.off)) base = { r, off };
  }
  return {
    latest,
    change: base ? Number((latest.value - base.r.value).toFixed(3)) : null,
    since: base ? base.r.date : null,
    unconfirmed,
  };
}
