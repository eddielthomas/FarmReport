// =============================================================================
// copernicus-notice.mjs: the notice Copernicus asks for where Sentinel data are adapted.
// -----------------------------------------------------------------------------
// "Contains modified Copernicus Sentinel data [Year]" (docs/features/report-change.md:76),
// with the years of the readings used, never a fixed year. Pure.
// The screens use the same rule: src/crm/components/farm/credit-words.ts.
// =============================================================================

// dates: reading dates (strings, Dates or null), any order → their UTC years, oldest first.
export function sentinelYears(dates) {
  const years = new Set();
  for (const d of dates ?? []) {
    if (d === null || d === undefined || d === '') continue;
    const ms = d instanceof Date ? d.getTime() : Date.parse(String(d));
    if (Number.isFinite(ms)) years.add(new Date(ms).getUTCFullYear());
  }
  return [...years].sort((a, b) => a - b);
}

// → "Contains modified Copernicus Sentinel data 2025, 2026." or null when no date is readable.
export function copernicusNotice(dates) {
  const years = sentinelYears(dates);
  return years.length ? `Contains modified Copernicus Sentinel data ${years.join(', ')}.` : null;
}

// A source line with the notice added at its end, when there is a year to give.
export const withNotice = (line, dates) => {
  const n = copernicusNotice(dates);
  return n ? `${line} ${n}` : line;
};
