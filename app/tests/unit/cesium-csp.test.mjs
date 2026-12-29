// The Cesium.js the build ships, made to fit the Content Security Policy: no eval (Knockout's
// global lookup) and no embedded blob: workers (scripts/vite/cesium-csp.mjs,
// docs/core/boot-hardening.md). These run against the installed Cesium, so an upgrade that
// moves either one fails here before it fails in a browser.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  KNOCKOUT_EVAL, EMBEDDED_WORKERS, hasEval, hasEmbeddedWorkers, cesiumForCspCode, cesiumForCsp, knockoutNoEvalEsbuild,
} from '../../scripts/vite/cesium-csp.mjs';
import { CSP_POLICY } from '../../api/v1/lib/hardening.mjs';

const APP = fileURLToPath(new URL('../../', import.meta.url));
const read = (rel) => readFileSync(join(APP, rel), 'utf8');
const SHIPPED = 'node_modules/cesium/Build/Cesium/Cesium.js';
const KNOCKOUT = 'node_modules/@cesium/widgets/Source/ThirdParty/knockout-3.5.1.js';
const script = /script-src ([^;]*)/.exec(CSP_POLICY)[1];

describe('Cesium as the Content Security Policy allows it', () => {
  test('the policy really has neither unsafe-eval nor blob: scripts (so this is needed)', () => {
    assert.doesNotMatch(script, /'unsafe-eval'/);
    assert.doesNotMatch(script, /blob:/);
  });

  test('the Cesium.js the build copies has the one eval and the embedded workers, and neither after', () => {
    const code = read(SHIPPED);
    assert.equal(code.split(KNOCKOUT_EVAL).length - 1, 1, "Knockout's eval is where the fix expects it");
    assert.equal(code.match(EMBEDDED_WORKERS)?.length, 1, 'the embedded workers are where the fix expects them');
    assert.ok(hasEval(code) && hasEmbeddedWorkers(code));
    const fixed = cesiumForCspCode(code);
    assert.ok(!hasEval(fixed), 'no eval left');
    assert.ok(!hasEmbeddedWorkers(fixed), 'no embedded workers left');
    // Only those two places changed: the eval became globalThis, the workers' string went.
    const workers = code.match(EMBEDDED_WORKERS)[0];
    assert.equal(fixed.length, code.length - KNOCKOUT_EVAL.length + 'this||globalThis'.length - workers.length);
    assert.ok(workers.length > 1_000_000, 'about 1.2 MB less to download');
    // Cesium then starts its workers from the files it ships, which the build copies to dist.
    assert.match(fixed, /typeof CESIUM_WORKERS<"u"/, 'Cesium still checks for embedded workers and finds none');
    for (const w of ['createGeometry', 'createVerticesFromHeightmap', 'upsampleQuantizedTerrainMesh', 'transferTypedArrayTest']) {
      assert.ok(existsSync(join(APP, 'node_modules/cesium/Build/Cesium/Workers', `${w}.js`)), w);
    }
  });

  test("Knockout's own source (the development pre-bundle) has the eval, and no embedded workers", () => {
    const code = read(KNOCKOUT);
    assert.ok(code.includes(KNOCKOUT_EVAL));
    assert.ok(!hasEval(cesiumForCspCode(code)));
  });

  test('the finders: eval calls and the (0,eval) form, not words that contain eval', () => {
    for (const s of ['eval("x")', 'a=(0,eval)("this")', 'a=(0, eval)("this")', ';eval (x)']) assert.ok(hasEval(s), s);
    for (const s of ['retrieval(x)', 'obj.eval(x)', 'evaluate(x)', '$eval(x)', 'this||globalThis']) assert.ok(!hasEval(s), s);
    assert.ok(hasEmbeddedWorkers('globalThis.CESIUM_WORKERS=atob("QQ==")'));
    assert.ok(!hasEmbeddedWorkers('if(!n&&typeof CESIUM_WORKERS<"u"){'));
  });

  test('the build step rewrites the copied file, runs last, and stops the build if either is left', async () => {
    const plugin = cesiumForCsp();
    assert.equal(plugin.apply, 'build');
    assert.equal(plugin.closeBundle.order, 'post');
    assert.equal(plugin.closeBundle.sequential, true, 'waits for vite-plugin-cesium to copy the file');
    const root = mkdtempSync(join(tmpdir(), 'cesium-csp-'));
    try {
      mkdirSync(join(root, 'dist', 'cesium'), { recursive: true });
      const file = join(root, 'dist', 'cesium', 'Cesium.js');
      plugin.configResolved({ root, build: { outDir: 'dist' } });
      writeFileSync(file, `"use strict";var T=Q(()=>{"use strict";globalThis.CESIUM_WORKERS=atob("QUJD")});(function(){var t=${KNOCKOUT_EVAL},n=t.document})();`);
      await plugin.closeBundle.handler();
      assert.equal(readFileSync(file, 'utf8'), '"use strict";var T=Q(()=>{"use strict";});(function(){var t=this||globalThis,n=t.document})();');
      writeFileSync(file, 'var x=eval("1+1");');
      await assert.rejects(plugin.closeBundle.handler(), /still has an eval/);
      writeFileSync(file, 'window.CESIUM_WORKERS = "x";');
      await assert.rejects(plugin.closeBundle.handler(), /still has its embedded workers/);
      rmSync(file);
      await plugin.closeBundle.handler(); // no Cesium.js copied: nothing to do
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('the development plugin matches only Knockout 3.5.1', async () => {
    let seen;
    knockoutNoEvalEsbuild.setup({ onLoad: (opts, fn) => { seen = { opts, fn }; } });
    assert.ok(seen.opts.filter.test('C:\\x\\node_modules\\@cesium\\widgets\\Source\\ThirdParty\\knockout-3.5.1.js'));
    assert.ok(seen.opts.filter.test('/x/node_modules/@cesium/widgets/Source/ThirdParty/knockout-3.5.1.js'));
    assert.ok(!seen.opts.filter.test('/x/knockout-es5.js'));
    const out = await seen.fn({ path: join(APP, KNOCKOUT) });
    assert.equal(out.loader, 'js');
    assert.ok(!hasEval(out.contents));
  });

  test('vite.config.js uses both, the build one after vite-plugin-cesium', () => {
    const cfg = read('vite.config.js');
    assert.match(cfg, /import \{ cesiumForCsp, knockoutNoEvalEsbuild \} from '\.\/scripts\/vite\/cesium-csp\.mjs';/);
    assert.ok(cfg.indexOf('cesium(),') < cfg.indexOf('cesiumForCsp(),'));
    assert.match(cfg, /esbuildOptions: \{ plugins: \[knockoutNoEvalEsbuild\] \}/);
  });
});
