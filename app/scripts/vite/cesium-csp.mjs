// =============================================================================
// scripts/vite/cesium-csp.mjs: Cesium as our Content Security Policy allows it.
// -----------------------------------------------------------------------------
// The policy (CSP_POLICY in api/v1/lib/hardening.mjs) has neither 'unsafe-eval' nor blob:
// in script-src. The Cesium.js the build ships (vite-plugin-cesium copies
// node_modules/cesium/Build/Cesium/Cesium.js to dist/cesium/) needs both, and every page
// but the marketing ones loads it. Found in the browser check of 2026-12-29
// (docs/core/boot-hardening.md, "Browser check"):
//
//   1. Knockout 3.5.1, bundled in Cesium, finds the global object with
//          this||(0,eval)("this")
//      Cesium.js is strict mode, so `this` is undefined there and the eval runs on every
//      page. Enforced, it throws and Cesium.js stops. globalThis is the same object.
//   2. Cesium.js carries its web workers inside itself (globalThis.CESIUM_WORKERS, 1.2 MB of
//      base64) and starts each one from a blob: that calls importScripts(blob:). Enforced,
//      every HD 3D worker fails. Without that copy Cesium starts its workers from
//      /cesium/Workers/*.js (module workers, same origin, which the build copies anyway):
//      the way the development server already runs them. Cesium.js is 1.2 MB smaller too.
//
// Used by vite.config.js:
//   cesiumForCsp()         the build: rewrites dist/cesium/Cesium.js after vite-plugin-cesium
//                          has copied it, and stops the build if either is still there.
//   knockoutNoEvalEsbuild  the development server's pre-bundle of 'cesium' (optimizeDeps),
//                          which has the Knockout eval but no embedded workers.
// Unit tested against the installed Cesium: tests/unit/cesium-csp.test.mjs.
// =============================================================================

import { readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** Knockout's global lookup, exactly as Cesium ships it (minified and in its source). */
export const KNOCKOUT_EVAL = 'this||(0,eval)("this")';
/** The embedded workers, as the minified Cesium.js assigns them. */
export const EMBEDDED_WORKERS = /globalThis\.CESIUM_WORKERS=atob\("[A-Za-z0-9+/=]*"\);?/g;

/** Any eval left in a script, as a word (not inside a longer name). */
export const hasEval = (code) => /(^|[^\w$.])eval\s*\(|\(0,\s*eval\)/.test(code);
/** Any assignment of embedded workers left. */
export const hasEmbeddedWorkers = (code) => /CESIUM_WORKERS\s*=/.test(code);

const withoutKnockoutEval = (code) => code.split(KNOCKOUT_EVAL).join('this||globalThis');

/** The code without Knockout's eval and without the embedded workers; nothing else changed. */
export function cesiumForCspCode(code) {
  return withoutKnockoutEval(code).replace(EMBEDDED_WORKERS, '');
}

/** Vite plugin for the build. Runs after every other closeBundle (vite-plugin-cesium's copy). */
export function cesiumForCsp({ cesiumBaseUrl = 'cesium/' } = {}) {
  let outDir = null;
  return {
    name: 'report-farm-cesium-csp',
    apply: 'build',
    configResolved(config) { outDir = resolve(config.root, config.build.outDir); },
    closeBundle: {
      order: 'post',
      sequential: true,
      async handler() {
        const file = join(outDir, cesiumBaseUrl, 'Cesium.js');
        if (!existsSync(file)) return;
        const fixed = cesiumForCspCode(await readFile(file, 'utf8'));
        const left = [hasEval(fixed) && 'an eval', hasEmbeddedWorkers(fixed) && 'its embedded workers'].filter(Boolean);
        if (left.length) {
          throw new Error(`${file} still has ${left.join(' and ')}: the Content Security Policy (CSP_POLICY in api/v1/lib/hardening.mjs) would stop HD 3D. Update scripts/vite/cesium-csp.mjs for this Cesium version.`);
        }
        await writeFile(file, fixed);
      },
    },
  };
}

/** esbuild plugin for the development pre-bundle of 'cesium' (Knockout's own source file). */
export const knockoutNoEvalEsbuild = {
  name: 'report-farm-knockout-no-eval',
  setup(build) {
    build.onLoad({ filter: /[\\/]knockout-3\.5\.1\.js$/ }, async (args) => ({
      contents: withoutKnockoutEval(await readFile(args.path, 'utf8')),
      loader: 'js',
    }));
  },
};
