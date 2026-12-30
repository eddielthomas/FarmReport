// Map popup content built from text nodes. Zone names and pin labels are typed by
// people, so they must never reach maplibre's setHTML().
export function popupLines(lines: Array<[text: string, css: string]>): HTMLElement {
  const root = document.createElement('div');
  for (const [text, css] of lines) {
    const el = document.createElement('div');
    el.style.cssText = css;
    el.textContent = text;
    root.append(el);
  }
  return root;
}
