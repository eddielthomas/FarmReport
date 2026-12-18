// What the server's answers mean, in plain words. Codes come from
// api/v1/farm/features/supplier-import/rules.mjs and handlers.mjs.
// Everything quoted here from the file is put on screen as text by React, never as markup.

export interface Problem {
  code: string; line?: number; region?: string; existing?: string | null; farm?: string; supplier?: string | null; limit?: string; allowed?: number;
}
export interface Row {
  line: number; supplier: string; new_supplier: boolean; farm: string; crops: string[];
  region: string | null; new_region: boolean;
  /** Measured from the outline, or null. A number typed in the file is only `file_acres`. */
  acres: number | null; acres_from: 'outline' | null; file_acres: number | null;
  problems: Problem[];
  /** Told, but they do not stop the import. */
  warnings: Problem[];
}
export interface Checked {
  format: 'csv' | 'geojson'; total: number; problems: number; warnings: number; ready: boolean;
  create: { farms: number; suppliers: string[]; regions: string[] };
  ignored: string[]; rows: Row[];
}
export interface Added { farms: number; suppliers: number; regions: number }

export const n = (x: number) => x.toLocaleString('en-US');
export const plural = (x: number, one: string, many: string) => `${n(x)} ${x === 1 ? one : many}`;
export const acres = (x: number) => x.toLocaleString('en-US', { maximumFractionDigits: x < 10 ? 1 : 0 });

const LIMIT: Record<string, (allowed: number) => string> = {
  farms: (a) => `your plan allows ${plural(a, 'farm', 'farms')}`,
  farm_acres: (a) => `your plan covers ${n(a)} acres of farms`,
  zones: (a) => `your plan allows ${plural(a, 'zone', 'zones')}, and your account already has more`,
  zone_acres: (a) => `your plan covers ${n(a)} acres of zones, and your account already has more`,
  plan: () => 'your account has no plan yet',
};
const limitWords = (p: Problem) =>
  p.limit && Object.hasOwn(LIMIT, p.limit) ? LIMIT[p.limit](p.allowed ?? 0) : 'it would go over what your plan allows';

/** One problem with one row. `where` names another row: "row 4" or "feature 3". */
export function problemText(p: Problem, where: (line: number) => string): string {
  switch (p.code) {
    case 'farm_missing': return 'The farm name is empty.';
    case 'farm_too_long': return 'The farm name is longer than 200 letters.';
    case 'supplier_missing': return 'The supplier is empty.';
    case 'supplier_too_long': return 'The supplier name is longer than 200 letters.';
    case 'region_too_long': return 'The region name is longer than 200 letters.';
    case 'crops_invalid': return 'The crops could not be read. Separate crops with ; or a comma, keep each under 120 letters, and give at most 20.';
    case 'looks_like_formula': return 'A name or crop starts with = + - or @. A spreadsheet would run it as a formula, so it is not taken. Take that mark off the start.';
    case 'acres_invalid': return 'The acres are not a number above zero. Write them like 120 or 1,250.5, or leave the cell empty.';
    case 'unreadable_text': return 'Some letters could not be read. Save the file as "CSV UTF-8" and choose it again.';
    case 'too_many_cells': return 'This row has more values than the file has columns. A name with a comma in it needs "quotes" around it.';
    case 'outline_missing': return 'This farm has no outline.';
    case 'outline_not_polygon': return 'The outline is not an area. Points and lines cannot be farms.';
    case 'outline_not_lonlat': return 'The outline is not in longitude and latitude. Save the map file in WGS 84 (EPSG:4326) and choose it again.';
    case 'outline_invalid': return 'The outline is not a valid shape: it may cross itself or not be closed.';
    case 'outline_too_detailed': return 'The outline has more than 5,000 corners. Simplify it in your map program and save the file again.';
    case 'outline_too_large': return 'The outline covers more than 10,000,000 acres, so it cannot be one farm. Check that it was drawn round the right place.';
    case 'outline_same_as_farm': return `The outline is the same as your farm "${p.farm ?? ''}".`;
    case 'outline_same_as_row': return `The outline is the same as ${where(p.line ?? 0)}.`;
    case 'duplicate_farm': return 'You already have a farm with this name under this supplier.';
    case 'same_name_as_farm':
      return `You already have a farm called "${p.farm ?? ''}" with no supplier. If it is this farm, take the row out and set its supplier on the farm's page. If not, give this farm another name.`;
    case 'same_name_other_supplier':
      return p.supplier
        ? `You already have a farm called "${p.farm ?? ''}" under ${p.supplier}. If they are different farms, this is fine.`
        : `You already have a farm called "${p.farm ?? ''}" under another supplier. If they are different farms, this is fine.`;
    case 'duplicate_row': return `The same supplier and farm are already in ${where(p.line ?? 0)}.`;
    case 'supplier_ambiguous': return 'You have two suppliers with this name, so we cannot tell which one is meant. Rename one of them first.';
    case 'region_ambiguous': return 'You have two sourcing regions with this name, so we cannot tell which one is meant. Rename one of them first.';
    case 'region_differs':
      return p.existing
        ? `This supplier is already in "${p.existing}", not "${p.region ?? ''}". An import never moves a supplier: change the region in the file, or leave it empty.`
        : `This supplier is already in your account with no region. An import never moves a supplier: leave the region empty.`;
    case 'region_conflict': return `This supplier is given another region, "${p.region ?? ''}", in ${where(p.line ?? 0)}. A supplier has one region.`;
    case 'over_limit': return `There is no room for this farm: ${limitWords(p)}.`;
    default: return 'Something about this row is not right.';
  }
}

const FILE: Record<string, string> = {
  file_required: 'Choose a file first.',
  file_too_large: 'The file is larger than 2 MB. Split it into smaller files and add them one after another.',
  file_empty: 'The file is empty.',
  no_rows: 'The file has column names but no farms under them.',
  invalid_csv: 'The file could not be read: a "quote" is opened and never closed. Check the file in a spreadsheet and save it again.',
  too_many_rows: 'The file has more than 500 farms. Split it into smaller files and add them one after another.',
  too_many_corners: 'The outlines in this file have more than 100,000 corners in all. Simplify them in your map program, or split the file.',
  import_running: 'Another file is being checked or added for your account right now. Try again in a minute.',
  import_took_too_long: 'Checking this file took too long, so it was stopped. Split it into smaller files, or simplify the outlines.',
  invalid_geojson: 'The map file could not be read. It may be cut off or not be GeoJSON.',
  not_a_feature_collection: 'The map file must be a GeoJSON FeatureCollection: a list of farm outlines.',
  not_lonlat: 'The map file is not in longitude and latitude. Save it in WGS 84 (EPSG:4326) and choose it again.',
  plan_limit_reached: 'Your plan has no room for these farms.',
  feature_not_available: 'Adding farms is not available on your account right now.',
  feature_not_in_plan: 'Adding farms is not part of your plan.',
  not_signed_in: 'You are signed out. Sign in again, then come back to this page.',
};

/** Why a whole file, or the request itself, was refused. */
export function fileText(code: string, detail?: string): string {
  if (code === 'missing_columns') {
    return `The file needs a "supplier" column and a "farm name" column. Missing: ${detail ?? 'see the example'}. The first line must hold the column names.`;
  }
  if (code.startsWith('missing_permission')) return 'Only owners and managers can add farms.';
  if (code === 'ambiguous_columns') return `Two columns could both be "${detail ?? ''}". Keep one and rename or remove the other.`;
  return Object.hasOwn(FILE, code) ? FILE[code] : 'The file could not be checked. Nothing was added. Try again in a minute.';
}
