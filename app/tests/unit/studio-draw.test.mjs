// The property map's Row and Measure tools (studio-draw.ts): what Row draws when no object
// is chosen, and how long a measured path is.
import test from 'node:test';
import assert from 'node:assert/strict';
import { rowObject, pathLengthM, lengthWords, ROW_NONE_REASON } from '../../src/crm/pages/farm/studio/studio-draw.ts';

const barn = { kind: 'barn', defaultGeomType: 'rect' };
const row = { kind: 'row', defaultGeomType: 'polyline' };
const fence = { kind: 'fence', defaultGeomType: 'polyline' };
const canal = { kind: 'canal', defaultGeomType: 'polyline' };
const cat = [barn, canal, row, fence];
const line = (kind) => ({ kind, geom: { type: 'polyline' } });

test('no object chosen: Crop Row', () => {
  assert.equal(rowObject(null, cat), row);
  assert.equal(rowObject(undefined, cat, []), row);
});

test('a line object already chosen is kept', () => {
  assert.equal(rowObject(fence, cat, [line('canal'), line('canal')]), fence);
});

test('a chosen object that is not a line is not drawn as a row', () => {
  assert.equal(rowObject(barn, cat), row);
});

test('the line type most used on the farm comes first', () => {
  assert.equal(rowObject(null, cat, [line('fence'), line('fence'), line('canal'), { kind: 'fence', geom: { type: 'point' } }]), fence);
  // a tie goes to the library order
  assert.equal(rowObject(null, cat, [line('fence'), line('canal')]), canal);
  // twins of kinds that are not line types are ignored
  assert.equal(rowObject(null, cat, [line('mystery')]), row);
});

test('no Crop Row in the library: the first line type', () => {
  assert.equal(rowObject(null, [barn, fence, canal]), fence);
});

test('no line type at all: null, and a reason to show', () => {
  assert.equal(rowObject(null, [barn]), null);
  assert.equal(rowObject(barn, []), null);
  assert.match(ROW_NONE_REASON, /row/);
});

test('path length', () => {
  assert.equal(pathLengthM([]), 0);
  assert.equal(pathLengthM([[0, 0]]), 0);
  // one degree of latitude is about 111.2 km
  const deg = pathLengthM([[0, 0], [0, 1]]);
  assert.ok(Math.abs(deg - 111195) < 50, String(deg));
  // there and back adds both legs
  assert.ok(Math.abs(pathLengthM([[0, 0], [0, 1], [0, 0]]) - 2 * deg) < 1);
});

test('length in words', () => {
  assert.equal(lengthWords(0), '0 m');
  assert.equal(lengthWords(NaN), '0 m');
  assert.equal(lengthWords(419.6), '420 m');
  assert.equal(lengthWords(1250), '1.25 km');
});
