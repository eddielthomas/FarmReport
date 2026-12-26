// The short line each action card shows while its details are shut (owner decision
// 2026-12-26: a summary per card, the rest opened on tap). Pure, so it can be tested on
// its own; the card itself is ActionCards.tsx.

/** The first check nobody has done yet, or null when every check is done (or there are none). */
export function nextCheck(steps: readonly { text: string; done: unknown }[]): string | null {
  return steps.find((s) => !s.done)?.text ?? null;
}

/** How serious, in the alert list's own words. Medium says nothing, as it does there. */
export function seriousWords(severity: string, category: string): string | null {
  if (severity !== 'high') return null;
  return category === 'greenness-drop' || category === 'below-minimum' ? 'Big drop' : 'Serious';
}

/** Which part of the farm the card is about. */
export function whereWords(zoneName: string | null, noStake: string | null): string {
  return zoneName ?? (noStake === 'zone_gone' ? 'A zone that has since been removed' : 'Whole farm');
}

/**
 * Said beside a shut card that holds something unsaved, so words typed and then shut
 * away are not forgotten. The details stay in the page while shut, so nothing is lost.
 * A save under way says so on its own, outside the details.
 */
export function unsavedWords(u: { note: string; valueOpen: boolean }): string | null {
  if (u.note.trim() !== '' && u.valueOpen) return 'Unsaved note and value per acre';
  if (u.note.trim() !== '') return 'Unsaved note';
  if (u.valueOpen) return 'Value per acre being changed';
  return null;
}

/** Which cards are open, by alert id. Kept above the list, so a card cut off by "Show fewer" opens as it was. */
export function toggleOpen(open: ReadonlySet<string>, id: string): ReadonlySet<string> {
  const n = new Set(open);
  if (n.has(id)) n.delete(id); else n.add(id);
  return n;
}
