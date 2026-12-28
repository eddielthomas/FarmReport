// Data credits shown on screen (docs/core/privacy-draft.md, "Credits shown on screen").
// Pure: the words and when they apply. The small components that draw them are in Credits.tsx.
// The server's report source lines use the same Copernicus rule: api/v1/farm/copernicus-notice.mjs.

// Copernicus asks for this where its Sentinel data are adapted (docs/features/report-change.md:76).
// The years are those of the readings shown, never a fixed year.
export function sentinelYears(dates: ReadonlyArray<string | Date | null | undefined>): number[] {
  const years = new Set<number>();
  for (const d of dates) {
    if (d === null || d === undefined || d === '') continue;
    const ms = d instanceof Date ? d.getTime() : Date.parse(String(d));
    if (Number.isFinite(ms)) years.add(new Date(ms).getUTCFullYear());
  }
  return [...years].sort((a, b) => a - b);
}

/** → "Contains modified Copernicus Sentinel data 2025, 2026." or null when no date is readable. */
export function copernicusNotice(dates: ReadonlyArray<string | Date | null | undefined>): string | null {
  const years = sentinelYears(dates);
  return years.length ? `Contains modified Copernicus Sentinel data ${years.join(', ')}.` : null;
}

// Esri World Imagery (docs/core/data-credits.md). Esri asks for "Powered by Esri" plus the
// layer's own source line, copied word for word from the service's copyrightText
// (services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer?f=json, read 2026-12-28;
// Maxar's imagery business is now Vantor). Check it again when Esri changes it.
export const ESRI_SOURCE = 'Source: Esri, Vantor, Earthstar Geographics, and the GIS User Community';
export const ESRI_URL = 'https://www.esri.com';
/** Plain text, for places that are not a map's attribution control (the twin illustration). */
export const ESRI_CREDIT = `Powered by Esri. ${ESRI_SOURCE}`;
/** For a MapLibre source's `attribution` (HTML): the word Esri linked to esri.com, as Esri recommends. */
export const ESRI_ATTRIBUTION = `Powered by <a href="${ESRI_URL}" target="_blank" rel="noreferrer">Esri</a> | ${ESRI_SOURCE}`;

// OpenStreetMap (docs/core/data-credits.md): the OSMF's accepted short form, linked to the
// copyright page, which names the ODbL.
export const OSM_CREDIT = '© OpenStreetMap contributors';
export const OSM_COPYRIGHT_URL = 'https://www.openstreetmap.org/copyright';

/** Whether a Find my farm outline came from OpenStreetMap: our own Nominatim lookup (OSM data,
 *  so still credited), or the gateway's OpenStreetMap land-use suggestion. A plain square
 *  around a dropped pin (source 'pin') holds no OpenStreetMap data. */
export const fromOpenStreetMap = (p: { source?: string; osm?: boolean } | null | undefined): boolean =>
  !!p && (p.source === 'osm' || p.osm === true);

// The Gallipoli research data (CC BY 4.0), loaded into demo accounts only by
// scripts/demo/load-rf2-demo.mjs, which stores the credit on the farm (docs/core/rf2-demo-data.md).
export interface ResearchCredit { citation: string; licence: string; licenceUrl: string; changes: string; orcid: { name: string; id: string; url: string } | null }

const GALLIPOLI_CHANGES = 'AGEO QFE-201 selected rain-free, non-overlapping windows and worked out each port\'s rise and its timing. Shown here as an example; the creators do not endorse Report.Farm.';
const VINCENZO_ORCID = { name: 'Vincenzo', id: '0000-0001-7486-4918', url: 'https://orcid.org/0000-0001-7486-4918' };

/**
 * The credit to draw for a farm's research data, or null.
 * customContext: the farm's custom_context as the API sends it. shown: whether the screen is
 * showing any of that data right now (rows of origin 'public_reference').
 * Only the Gallipoli demo farm carries one; a customer's farm never does.
 */
export function researchCredit(customContext: unknown, shown: boolean): ResearchCredit | null {
  if (!shown || !customContext || typeof customContext !== 'object') return null;
  const c = customContext as Record<string, unknown>;
  if (c.rf2_demo !== 'gallipoli' || typeof c.citation !== 'string' || !c.citation.trim()) return null;
  const licenceUrl = typeof c.licence_url === 'string' && /^https:\/\/creativecommons\.org\//.test(c.licence_url) ? c.licence_url : 'https://creativecommons.org/licenses/by/4.0/';
  return {
    citation: c.citation.trim(),
    licence: typeof c.licence === 'string' && c.licence.trim() ? c.licence.trim() : 'CC BY 4.0',
    licenceUrl,
    changes: GALLIPOLI_CHANGES,
    orcid: c.citation.includes('Vincenzo') ? VINCENZO_ORCID : null,
  };
}

/** Whether rows of these origins include research data that needs the credit. */
export const showsResearchData = (origins: ReadonlyArray<string | null | undefined>): boolean => origins.includes('public_reference');
