// Checks a stored passport against the fingerprint printed in it, the same way the server
// made it (api/v1/farm/features/report-passport/rules.mjs canonical() and fingerprint()):
// JSON with every object's keys sorted, no spaces, undefined left out, without the seal,
// then SHA-256 in hex.

export function canonical(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map((x) => (x === undefined ? 'null' : canonical(x))).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).sort().filter((k) => o[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`;
}

/** 'holds' | 'broken', or 'unknown' where the browser cannot work out SHA-256 (a page not on https). */
export async function checkSeal(body: Record<string, unknown>, sha256: string): Promise<'holds' | 'broken' | 'unknown'> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return 'unknown';
  const { seal: _seal, ...rest } = body;
  const digest = await subtle.digest('SHA-256', new TextEncoder().encode(canonical(rest)));
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return hex === sha256 ? 'holds' : 'broken';
}
