// =============================================================================
// studio-layout.ts — which layout the property map uses, and which map tools a person sees.
// -----------------------------------------------------------------------------
// Phone (up to 767 px wide): the map takes the screen, the tools sit in a short bar with a
// More menu, and the twin panel is a sheet at the bottom that opens and closes. Wider: the
// tool rail on the left and the twin panel on the right, as before.
//
// Viewers (studio-roles.ts) see only the tools that change nothing: select, measure, the
// spotlight and labels, crop health and reports. Drawing, moving, deleting, undo and redo
// are for owners and managers. Pure, tested in tests/unit/studio-layout.test.mjs.
// =============================================================================

export const PHONE_MAX_WIDTH = 767;
export const PHONE_QUERY = `(max-width: ${PHONE_MAX_WIDTH}px)`;
export type StudioLayout = 'phone' | 'desktop';

export function studioLayout(width: number): StudioLayout {
  return Number.isFinite(width) && width > 0 && width <= PHONE_MAX_WIDTH ? 'phone' : 'desktop';
}

export type MapToolId =
  | 'select' | 'edit' | 'measure' | 'parcel' | 'freehand'
  | 'library' | 'rect' | 'circle' | 'row' | 'duplicate' | 'delete' | 'undo' | 'redo'
  | 'isolate' | 'labels' | 'health' | 'reports';

/** Every map tool in rail order, with the group it sits in (a line is drawn between groups). */
export const MAP_TOOLS: readonly { id: MapToolId; group: number; edits: boolean }[] = [
  { id: 'select', group: 0, edits: false },
  { id: 'edit', group: 0, edits: true },
  { id: 'measure', group: 1, edits: false },
  { id: 'parcel', group: 1, edits: true },
  { id: 'freehand', group: 1, edits: true },
  { id: 'library', group: 2, edits: true },
  { id: 'rect', group: 2, edits: true },
  { id: 'circle', group: 2, edits: true },
  { id: 'row', group: 2, edits: true },
  { id: 'duplicate', group: 2, edits: true },
  { id: 'delete', group: 2, edits: true },
  { id: 'undo', group: 2, edits: true },
  { id: 'redo', group: 2, edits: true },
  { id: 'isolate', group: 3, edits: false },
  { id: 'labels', group: 3, edits: false },
  { id: 'health', group: 4, edits: false },
  { id: 'reports', group: 4, edits: false },
];

export function isEditTool(id: MapToolId): boolean {
  return MAP_TOOLS.find((t) => t.id === id)?.edits ?? true;
}

/** The tools a person sees, in rail order. */
export function studioTools(canEdit: boolean): MapToolId[] {
  return MAP_TOOLS.filter((t) => canEdit || !t.edits).map((t) => t.id);
}

export function toolGroup(id: MapToolId): number {
  return MAP_TOOLS.find((t) => t.id === id)?.group ?? 0;
}

/** What the map does on a click. Only select and measure are open to viewers. */
export type MapMode = 'select' | 'edit' | 'measure' | 'parcel' | 'place' | 'rect' | 'circle' | 'row' | 'freehand';
export function modeAllowed(mode: MapMode, canEdit: boolean): boolean {
  return canEdit || mode === 'select' || mode === 'measure';
}

/** On a phone, the few tools on the bar; the rest of what the person may use is in More. */
const PHONE_BAR: Record<'editor' | 'viewer', MapToolId[]> = {
  editor: ['select', 'parcel', 'library', 'undo'],
  viewer: ['select', 'measure', 'isolate'],
};
export function phoneToolSplit(canEdit: boolean): { bar: MapToolId[]; more: MapToolId[] } {
  const tools = studioTools(canEdit);
  const want = PHONE_BAR[canEdit ? 'editor' : 'viewer'];
  return { bar: tools.filter((t) => want.includes(t)), more: tools.filter((t) => !want.includes(t)) };
}

/** The gap kept between the map credit and the notes stacked above it, in px. */
export const CREDIT_GAP_PX = 8;
/** How far up from the map's bottom edge the bottom stacks start (the soil note and the
 *  deleted-twin chip on a phone; the chip and the parcel strip on a desktop): just above the
 *  map credit, which is one line on a wide map and up to three on a narrow one. `fallback`
 *  until the credit has been measured. */
export function creditClearance(mapBottom: number, creditTop: number | null | undefined, fallback: number): number {
  if (creditTop == null || !Number.isFinite(mapBottom) || !Number.isFinite(creditTop)) return fallback;
  return Math.max(0, Math.ceil(mapBottom - creditTop)) + CREDIT_GAP_PX;
}
