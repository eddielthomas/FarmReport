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

// Satellite map imagery (docs/core/data-credits.md): EOxCloudless 2016, CC BY 4.0. The words are
// the layer's own attribution, copied word for word from EOX's tile service capabilities
// (tiles.maps.eox.at/wmts/1.0.0/WMTSCapabilities.xml, layer s2cloudless_3857, read 2026-12-28).
// Only the 2016 (and 2017) layers are CC BY; 2018 onward are non-commercial. The tile URL is in basemap.ts.
export const IMAGERY_URL = 'https://cloudless.eox.at';
export const IMAGERY_LICENCE = 'CC BY 4.0';
export const IMAGERY_LICENCE_URL = 'https://creativecommons.org/licenses/by/4.0/';
export const IMAGERY_SOURCE = 'EOxCloudless https://cloudless.eox.at by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016)';
/** Plain text, for places that are not a map's attribution control (the twin illustration, the 3D globe). */
export const IMAGERY_CREDIT = `${IMAGERY_SOURCE}, ${IMAGERY_LICENCE}`;
/** For a MapLibre source's `attribution` (HTML): the same words, with the site and the licence linked. */
export const IMAGERY_ATTRIBUTION =
  `EOxCloudless <a href="${IMAGERY_URL}" target="_blank" rel="noreferrer">https://cloudless.eox.at</a> by EOX IT Services GmbH ` +
  `(Contains modified Copernicus Sentinel data 2016), <a href="${IMAGERY_LICENCE_URL}" target="_blank" rel="noreferrer">${IMAGERY_LICENCE}</a>`;

// Sharper aerial imagery for US farms (docs/core/data-credits.md): USGS The National Map,
// USGSImageryOnly (mostly 1 m USDA NAIP). Public domain, no restrictions; USGS asks for an
// acknowledgement. The first part is the service's own credit text (its copyrightText, read
// 2026-12-28, minus the refresh date); the second is the acknowledgement USGS's terms FAQ requests
// (usgs.gov/faqs/what-are-terms-uselicensing-map-services-and-data-national-map). The tile URL is in basemap.ts.
export const US_IMAGERY_URL = 'https://www.usgs.gov/programs/national-geospatial-program/national-map';
export const US_IMAGERY_SOURCE = 'USDA, USGS The National Map: Orthoimagery';
export const US_IMAGERY_ACK = 'Map services and data available from U.S. Geological Survey, National Geospatial Program';
/** Plain text, for places that are not a map's attribution control (the twin illustration). */
export const US_IMAGERY_CREDIT = `${US_IMAGERY_SOURCE}. ${US_IMAGERY_ACK}`;
/** The short form, for the map's credit control: the full lines wrap to four on a phone and cover
 *  Studio's notes (owner decision 2026-12-28). USGS only requests the acknowledgement, with no
 *  restriction, so the control names the source and the full words stay in US_IMAGERY_CREDIT
 *  (the twin illustration caption) and docs/core/data-credits.md. */
export const US_IMAGERY_SHORT = 'USDA, USGS The National Map';
/** For a MapLibre source's `attribution` (HTML): the short form, The National Map linked. */
export const US_IMAGERY_ATTRIBUTION =
  `USDA, <a href="${US_IMAGERY_URL}" target="_blank" rel="noreferrer">USGS The National Map</a>`;

// OpenStreetMap (docs/core/data-credits.md): the OSMF's accepted short form, linked to the
// copyright page, which names the ODbL.
export const OSM_CREDIT = '© OpenStreetMap contributors';
export const OSM_COPYRIGHT_URL = 'https://www.openstreetmap.org/copyright';
/** For a MapLibre source's `attribution` (HTML): the short form, linked to the copyright page. */
export const OSM_ATTRIBUTION = `<a href="${OSM_COPYRIGHT_URL}" target="_blank" rel="noreferrer">${OSM_CREDIT}</a>`;

// Street maps (docs/core/map-tile-terms.md): OpenFreeMap's credit, word for word from its terms.
// MapLibre shows it from OpenFreeMap's own tile description; this is the plain-text form.
export const OPENFREEMAP_CREDIT = 'OpenFreeMap © OpenMapTiles Data from OpenStreetMap';

// The 3D terrain of the staff 2D map: the "Terrain Tiles" dataset on AWS Open Data
// (s3://elevation-tiles-prod), whose licence is its sources' credits
// (https://github.com/tilezen/joerd/blob/master/docs/attribution.md, read 2026-12-29). That page
// gives the full list "Required attribution" (not the Mapzen-hosted one: we do not use Mapzen's
// service) and says it must "appear in a place that is reasonable to the medium". On a map the
// attribution control is that place; MapLibre shows a terrain source's credit only while the
// terrain is on. Every line of the list is kept, shortened only where marked by the source.
export const TERRAIN_TILES_ATTRIBUTION_URL = 'https://github.com/tilezen/joerd/blob/master/docs/attribution.md';
export const TERRAIN_SOURCES = [
  'ArcticDEM terrain data DEM(s) were created from DigitalGlobe, Inc., imagery and funded under National Science Foundation awards 1043681, 1559691, and 1542736',
  'Australia terrain data © Commonwealth of Australia (Geoscience Australia) 2017',
  'Austria terrain data © offene Daten Österreichs – Digitales Geländemodell (DGM) Österreich',
  'Canada terrain data contains information licensed under the Open Government Licence – Canada',
  'Europe terrain data produced using Copernicus data and information funded by the European Union - EU-DEM layers',
  'Global ETOPO1 terrain data U.S. National Oceanic and Atmospheric Administration',
  'Mexico terrain data source: INEGI, Continental relief, 2016',
  'New Zealand terrain data Copyright 2011 Crown copyright (c) Land Information New Zealand and the New Zealand Government (All rights reserved)',
  'Norway terrain data © Kartverket',
  'United Kingdom terrain data © Environment Agency copyright and/or database right 2015. All rights reserved',
  'United States 3DEP (formerly NED) and global GMTED2010 and SRTM terrain data courtesy of the U.S. Geological Survey',
] as const;
export const TERRAIN_CREDIT =
  `Terrain: <a href="${TERRAIN_TILES_ATTRIBUTION_URL}" target="_blank" rel="noreferrer">Terrain Tiles</a> (AWS Open Data). ${TERRAIN_SOURCES.join('; ')}.`;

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
