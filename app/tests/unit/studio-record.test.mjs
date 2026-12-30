// What the Twin Studio says about a twin's record: no made-up score, and a satellite build
// never shows codes or raw numbers nobody can read, nor replaces what the person typed in.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  recordDetails, detailsWords, buildReadings, mergeBuildReadings, buildDateWords, RECORD_DETAILS,
} from '../../src/crm/lib/studio-record.ts';

const blank = () => ({ specs: {}, maintenance: [], docs: [], status: { online: false, readings: [] } });
const ON = Date.UTC(2026, 11, 20, 12);

test('details count only what was filled in; marking it in service is not a detail', () => {
  assert.deepEqual(recordDetails(blank()), { filled: 0, total: RECORD_DETAILS.length });
  const on = { ...blank(), status: { online: true, readings: [{ label: 'x', value: '1' }] } };
  assert.equal(recordDetails(on).filled, 0);
  const full = { specs: { notes: 'Barn', vendor: 'V', installDate: '2020-01-01', sizeLabel: '40 ft' }, maintenance: [{}], docs: [{}], status: { online: false, readings: [] } };
  assert.deepEqual(recordDetails(full), { filled: 6, total: 6 });
  assert.equal(recordDetails({ ...blank(), specs: { notes: '   ' } }).filled, 0);
  assert.equal(detailsWords({ filled: 2, total: 6 }), '2 of 6 details filled in');
});

test('a build keeps only the values it can name, rounded and dated', () => {
  const r = buildReadings({ ndvi: 0.734912, foo_idx_v3: 12.3456, NDMI: '0.1', ndwi: 'n/a', evi: { a: 1 } }, 14, ON);
  const on = buildDateWords(ON);
  assert.equal(on, '20 Dec 2026');
  assert.deepEqual(r, [
    { label: `Satellite signals found (${on})`, value: '14', from: 'build' },
    { label: `Crop greenness (NDVI) (${on})`, value: '0.73', from: 'build' },
    { label: `Crop moisture (NDMI) (${on})`, value: '0.10', from: 'build' },
  ]);
  for (const x of r) {
    assert.doesNotMatch(x.label, /AlphaGeo|AOI|Orbiters|Rasters|foo_idx/);
  }
  assert.deepEqual(buildReadings(null, null, ON), []);
  assert.deepEqual(buildReadings([1, 2], 0, ON), []);
  assert.ok(buildReadings({ ndvi: 1, ndmi: 1, ndwi: 1, evi: 1, soil_moisture: 1, lst_c: 1, cloud_cover: 1 }, 3, ON).length <= 6);
});

test('a rebuild replaces only what an earlier build added, never what the person typed', () => {
  const mine = { label: 'Pump pressure', value: '40', unit: 'psi' };
  const old = { label: 'Crop greenness (NDVI) (1 Dec 2026)', value: '0.50', from: 'build' };
  const fresh = buildReadings({ ndvi: 0.6 }, null, ON);
  assert.deepEqual(mergeBuildReadings([mine, old], fresh), [mine, ...fresh]);
  assert.deepEqual(mergeBuildReadings(undefined, fresh), fresh);
});

test('the twin built from satellite images keeps the notes and no internal names or ids', () => {
  const src = readFileSync(new URL('../../src/crm/lib/scan-jobs.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /notes:\s*`HD twin composed by AlphaGeo/);
  assert.doesNotMatch(src, /label:\s*'(Orbiters|Rasters)'/);
  assert.match(src, /mergeBuildReadings\(base\?\.status\.readings/);
});

// Twins moved to the server on 2026-12-24 (features/twin-store). The note used to say they
// were "Saved only in this browser"; it must now say what is true, and no studio screen may
// still say the old words.
test('the save note says twins are saved for the team, and no screen says browser-only', () => {
  const ui = readFileSync(new URL('../../src/crm/pages/farm/studio/studio-ui.tsx', import.meta.url), 'utf8');
  const text = /SAVED_TEXT = '([^']+)'/.exec(ui)?.[1] ?? '';
  assert.match(text, /Saved for your team/);
  assert.match(text, /owners and managers/);
  for (const f of ['studio-ui.tsx', 'StudioMap.tsx', 'TwinDetail.tsx', 'TwinStudio.tsx']) {
    const src = readFileSync(new URL(`../../src/crm/pages/farm/studio/${f}`, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /[Ss]aved only in this browser|Saved in this browser/, f);
  }
  // A change that did not reach the server is said in words, with a way to try again.
  assert.match(ui, /role="alert"[\s\S]*saveError[\s\S]*Try again/);
});

test('no browser confirm() dialogs left in the studio screens', () => {
  for (const f of ['StudioMap.tsx', 'TwinDetail.tsx', 'TwinStudio.tsx']) {
    const src = readFileSync(new URL(`../../src/crm/pages/farm/studio/${f}`, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /(^|[^\w.])confirm\(/, f);
  }
});
