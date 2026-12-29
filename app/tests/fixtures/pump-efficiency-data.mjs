// Made-up pump records for the pump-efficiency tests. Not from any real farm or pump.
//
// One pump, read every hour by an electricity meter and a water meter (both registers by
// default). It pumps from 06:00 to 18:00 UTC every day at `flow` m³ per hour using
// `intensity` kWh per m³; outside those hours nothing is used (or `idleKw`).
// Each reading: { t (ms, UTC), v, ok, day ('YYYY-MM-DD' farm-local) }.

export const H = 3_600_000;
export const DAY = 24 * H;
export const HEADER = 'instrument,kind,zone_id,depth_cm,observed_at,value,unit';
export const START = Date.UTC(2026, 5, 1);      // 2026-06-01

const dayOf = (tz, t) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(t));

export function pumpReadings({
  start = START, days = 110, tz = 'UTC',
  flow = () => 50, intensity = () => 0.3, idleKw = 0, pumping = (t) => { const h = new Date(t).getUTCHours(); return h > 6 && h <= 18; },
  energyMode = 'total', waterMode = 'total', resetEnergyAt = null, resetWaterAt = null,
  failEnergy = () => false, failWater = () => false, skipWater = () => false, waterShiftMin = 0,
} = {}) {
  const energy = []; const water = [];
  let kwh = 12_000; let litres = 9_000_000;
  for (let t = start; t <= start + days * DAY; t += H) {
    let dk = idleKw; let dl = 0;
    if (pumping(t)) { const m3 = flow(t); dl = m3 * 1000; dk = m3 * intensity(t); }
    kwh += dk; litres += dl;
    const eReg = resetEnergyAt !== null && t >= resetEnergyAt ? kwh - 11_000 : kwh;
    const wReg = resetWaterAt !== null && t >= resetWaterAt ? litres - 8_000_000 : litres;
    const ev = energyMode === 'total' ? eReg : dk;
    const wv = waterMode === 'total' ? wReg : dl;
    energy.push({ t, v: failEnergy(t) ? null : Math.round(ev * 1000) / 1000, ok: !failEnergy(t), day: dayOf(tz, t) });
    if (!skipWater(t)) {
      const tw = t + waterShiftMin * 60_000;
      water.push({ t: tw, v: failWater(t) ? null : Math.round(wv * 1000) / 1000, ok: !failWater(t), day: dayOf(tz, tw) });
    }
  }
  return { energy, water };
}

// The same as a CSV for farm-instruments, as a person would bring it in.
export function pumpCsv(zoneId, opts = {}, { energyLabel = 'Well 1 kWh', waterLabel = 'Well 1 flow', energyKind = 'energy_total', waterKind = 'meter_total' } = {}) {
  const { energy, water } = pumpReadings(opts);
  const iso = (t) => new Date(t).toISOString();
  const lines = [HEADER];
  for (const r of energy) lines.push(`${energyLabel},${energyKind},,,${iso(r.t)},${r.v ?? ''},kWh`);
  for (const r of water) lines.push(`${waterLabel},${waterKind},${zoneId},,${iso(r.t)},${r.v ?? ''},L`);
  return `${lines.join('\n')}\n`;
}
