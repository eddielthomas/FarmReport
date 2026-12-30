// Made-up instrument records for the RF2 package C tests (farm-instruments, water-iq,
// response-iq, irrigation-receipt, data-quality-watch). Not from any real farm.
//
// One zone, hourly: a register water meter, three probes at 30 cm and three at 60 cm,
// and a farm-wide rain gauge. Waterings are [start (ms, UTC), hours, litres].
// rise(port, t) adds to a probe's 0.200 at time t; ports 1, 3, 5 are 30 cm and 2, 4, 6 are 60 cm.

export const H = 3_600_000;
export const HEADER = 'instrument,kind,zone_id,depth_cm,observed_at,value,unit';

export function records(zoneId, {
  start = Date.UTC(2026, 6, 8, 0), days = 6, water = [], rain = () => 0, rise = () => 0,
  blankProbe = () => false, meter = 'Main meter', gauge = 'Rain gauge', stuck = null, reset = null,
} = {}) {
  const lines = [HEADER];
  let total = 500_000;
  const iso = (t) => new Date(t).toISOString();
  for (let t = start; t < start + days * 24 * H; t += H) {
    const w = water.find(([s, hours]) => t > s && t <= s + hours * H);
    if (w) total += w[2] / w[1];
    const reg = reset !== null && t >= reset ? total - 400_000 : total;
    lines.push(`${meter},meter_total,${zoneId},,${iso(t)},${reg},L`);
    lines.push(`${gauge},rain,,,${iso(t)},${rain(t)},mm`);
    for (const port of [1, 3, 5, 2, 4, 6]) {
      const depth = port % 2 ? 30 : 60;
      const v = stuck === port ? 0.25 : Math.round((0.2 + rise(port, t)) * 1e6) / 1e6;
      lines.push(`Port${port},probe,${zoneId},${depth},${iso(t)},${blankProbe(port, t) ? '' : v},m3/m3`);
    }
  }
  return `${lines.join('\n')}\n`;
}

// A probe response: ports in `ports` rise by `by` from `after` onwards.
export const riseFrom = (after, ports, by = 0.01) => (port, t) => (t > after && ports.includes(port) ? by : 0);
