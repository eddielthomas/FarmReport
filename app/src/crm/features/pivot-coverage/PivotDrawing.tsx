// A small drawing of one pivot from above: north up, rings along the arm, sectors around.
// Parts that read warm again and again are filled and numbered; every state also has words in
// the key below it and in the list of checks, so nothing depends on colour.
import type { Part, PartState } from './types';

const SIZE = 220;
const C = SIZE / 2;
const R = SIZE / 2 - 14;
const FILL: Record<PartState, string> = {
  flagged: 'var(--accent)',
  held: 'var(--surface-sunken)',
  judged: 'var(--surface)',
  too_few: 'var(--surface-sunken)',
  unseen: 'var(--surface-sunken)',
};
const KEY: { state: PartState; words: string }[] = [
  { state: 'flagged', words: 'Warm again and again' },
  { state: 'held', words: 'Held back (dashed)' },
  { state: 'judged', words: 'Judged, not flagged' },
  { state: 'too_few', words: 'Not judged yet' },
];

const pt = (r: number, deg: number) => {
  const a = (deg * Math.PI) / 180;
  return [C + r * Math.sin(a), C - r * Math.cos(a)];
};
function wedge(r0: number, r1: number, a0: number, a1: number) {
  const span = ((a1 - a0) + 360) % 360 || 360;
  if (span >= 359.99) {
    // A whole ring: two half arcs.
    const [ox, oy] = pt(r1, 0); const [mx, my] = pt(r1, 180); const [ix, iy] = pt(r0, 0); const [jx, jy] = pt(r0, 180);
    return `M${ox},${oy} A${r1},${r1} 0 1 1 ${mx},${my} A${r1},${r1} 0 1 1 ${ox},${oy} Z`
      + (r0 > 0 ? ` M${ix},${iy} A${r0},${r0} 0 1 0 ${jx},${jy} A${r0},${r0} 0 1 0 ${ix},${iy} Z` : '');
  }
  const big = span > 180 ? 1 : 0;
  const [x1, y1] = pt(r1, a0); const [x2, y2] = pt(r1, a0 + span); const [x3, y3] = pt(r0, a0 + span); const [x4, y4] = pt(r0, a0);
  return r0 > 0
    ? `M${x1},${y1} A${r1},${r1} 0 ${big} 1 ${x2},${y2} L${x3},${y3} A${r0},${r0} 0 ${big} 0 ${x4},${y4} Z`
    : `M${C},${C} L${x1},${y1} A${r1},${r1} 0 ${big} 1 ${x2},${y2} Z`;
}

export function PivotDrawing({ parts, radiusM, name }: { parts: Part[]; radiusM: number; name: string }) {
  if (!parts.length || !(radiusM > 0)) return null;
  const scale = R / radiusM;
  const flagged = parts.filter((p) => p.state === 'flagged').length;
  const held = parts.filter((p) => p.state === 'held').length;
  return (
    <figure className="flex flex-wrap items-start gap-4">
      <svg width={SIZE} height={SIZE} viewBox={`0 0 ${SIZE} ${SIZE}`} role="img" className="shrink-0"
        aria-label={`${name} from above, north up: ${parts.length} parts, ${flagged} warm again and again${held ? `, ${held} held back` : ''}.`}>
        {parts.map((p) => (
          <path key={`${p.ring}:${p.sector}`} d={wedge(p.from_m * scale, p.to_m * scale, p.from_deg, p.to_deg)}
            fill={FILL[p.state]} stroke="var(--border-strong)" strokeWidth={p.state === 'flagged' ? 1.2 : 0.6}
            strokeDasharray={p.state === 'held' ? '3 2' : undefined} opacity={p.state === 'unseen' ? 0.6 : 1}>
            <title>{`Ring ${p.ring}, sector ${p.sector}: ${p.words}${p.warm !== null ? ` (warm in ${p.warm} of ${p.of} passes)` : ''}`}</title>
          </path>
        ))}
        <text x={C} y={10} textAnchor="middle" fontSize="10" fill="var(--fg-muted)">N</text>
        <circle cx={C} cy={C} r={2} fill="var(--fg)" />
      </svg>
      <figcaption className="min-w-[10rem] space-y-1 text-[12px] text-[var(--fg-muted)]">
        <p>From above, north at the top. Rings run along the arm from the centre; sectors go round.</p>
        <ul className="space-y-0.5">
          {KEY.map((k) => (
            <li key={k.state} className="flex items-center gap-2">
              <svg width="14" height="14" aria-hidden><rect x="1" y="1" width="12" height="12" fill={FILL[k.state]} stroke="var(--border-strong)" strokeDasharray={k.state === 'held' ? '3 2' : undefined} /></svg>
              {k.words}
            </li>
          ))}
        </ul>
      </figcaption>
    </figure>
  );
}
