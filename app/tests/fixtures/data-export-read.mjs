// Reads back what the data export wrote, the way a spreadsheet would split it.
// Used by tests/unit/data-export.test.mjs and tests/integration/data-export.test.mjs.

// CSV text (RFC 4180) → rows of cells, all text. The byte-order mark is dropped.
export function readCsv(text) {
  const rows = []; let row = []; let cell = ''; let quoted = false;
  const s = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"' && s[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false; else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; } else if (ch === '\r' && s[i + 1] === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; i++; } else cell += ch;
  }
  if (quoted) throw new Error('a quoted cell was never closed');
  if (cell !== '' || row.length) throw new Error('the last line has no line end');
  return rows;
}

// CSV text → one object per row, keyed by the header line.
export function readTable(text) {
  const [head, ...rows] = readCsv(text);
  for (const r of rows) if (r.length !== head.length) throw new Error(`a row has ${r.length} cells, the header has ${head.length}`);
  return rows.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
}

// What a spreadsheet does with a cell: a formula is run, anything else is shown.
export const wouldRun = (cellText) => /^[=+\-@]/.test(cellText.trimStart()) && Number.isNaN(Number(cellText));
