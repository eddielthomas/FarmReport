// HD 3D (Cesium) loads in dev and shows the open imagery, not Cesium's Ion default.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfigFromFile } from 'vite';

const APP = fileURLToPath(new URL('../../', import.meta.url));
const read = (p) => readFileSync(join(APP, p), 'utf8');

describe('vite config: Cesium in dev', () => {
  test('cesium is pre-bundled, never excluded (its CommonJS deps need converting)', async () => {
    const { config } = await loadConfigFromFile({ command: 'serve', mode: 'development' }, join(APP, 'vite.config.js'), APP, 'silent');
    const od = config.optimizeDeps ?? {};
    assert.ok((od.include ?? []).includes('cesium'), 'optimizeDeps.include must list cesium');
    assert.ok(!(od.exclude ?? []).includes('cesium'), 'excluding cesium serves mersenne-twister etc. raw: "does not provide an export named default"');
  });
  test('the reason still holds: Cesium imports a CommonJS package', () => {
    const pkg = JSON.parse(read('node_modules/mersenne-twister/package.json'));
    assert.notEqual(pkg.type, 'module');
    assert.match(read('node_modules/@cesium/engine/Source/Core/Math.js'), /from "mersenne-twister"/);
  });
});

describe('hd-3d.js: base imagery', () => {
  test('the base layer is passed as baseLayer (Cesium 1.104+ ignores imageryProvider)', () => {
    const src = read('src/engines/hd-3d.js');
    assert.match(src, /baseLayer:\s+new ImageryLayer\(initialProvider\)/);
    assert.doesNotMatch(src, /^\s*imageryProvider:/m);
  });
});
