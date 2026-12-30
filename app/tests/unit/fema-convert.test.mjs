// The Python converter for FEMA's zips (scripts/data/fema-convert.py), on a small file
// geodatabase made here: in web mercator, with heights, a NaN size, a date, an address and
// a building without a footprint. Skipped when this computer's Python has no pyogrio
// (FEMA_PYTHON, else "python").
import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const APP = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = join(APP, 'scripts', 'data', 'fema-convert.py');
const PY = process.env.FEMA_PYTHON || 'python';
const py = (args, opts = {}) => spawnSync(PY, ['-E', '-P', ...args], { encoding: 'utf8', timeout: 120_000, ...opts });
const probe = py(['-c', 'import pyogrio, shapely, pyproj, pyarrow, numpy']);
const skip = probe.status === 0 ? false : `no Python with pyogrio, shapely, pyproj, pyarrow and numpy (${PY}): ${(probe.error?.message ?? probe.stderr ?? '').trim().split('\n').pop()}`;

// Writes <dir>/<name>.gdb with one polygon layer, zips it as <dir>/<name>.zip.
const MAKE = String.raw`
import sys, os, zipfile, numpy as np, shapely
from pyogrio.raw import write
from pyproj import Transformer
d, name, fema = sys.argv[1], sys.argv[2], sys.argv[3] == "1"
to3857 = Transformer.from_crs(4326, 3857, always_xy=True)
def square(lon, lat, z):
    pts = [(lon, lat), (lon + 0.0002, lat), (lon + 0.0002, lat + 0.0002), (lon, lat + 0.0002), (lon, lat)]
    return shapely.MultiPolygon([shapely.Polygon([(*to3857.transform(x, y), z) for x, y in pts])])
geoms = [square(-93.68, 42.0, 10.0), square(-93.67, 42.01, 12.5), None]
wkb = np.array([shapely.to_wkb(g, include_srid=False) if g is not None else None for g in geoms], dtype=object)
if fema:
    fields = ["OCC_CLS", "PRIM_OCC", "SQFEET", "IMAGE_DATE", "LATITUDE", "LONGITUDE", "PROP_ADDR", "HEIGHT"]
    data = [np.array(["Agriculture", "Residential", "Unclassified"], dtype=object),
            np.array(["Agriculture", "Single Family Dwelling", "Unclassified"], dtype=object),
            np.array([5200.5, np.nan, 900.0]),
            np.array(["2025-07-14T00:00:00", "2025-07-14T00:00:00", "NaT"], dtype="datetime64[ms]"),
            np.array([42.0001, 42.0101, np.nan]), np.array([-93.6799, -93.6699, np.nan]),
            np.array(["1 Made Up Road", "2 Made Up Road", "3"], dtype=object), np.array([4.0, 6.0, 3.0])]
else:
    fields = ["NAME"]
    data = [np.array(["a", "b", "c"], dtype=object)]
gdb = os.path.join(d, name + ".gdb")
write(gdb, wkb, data, fields, layer=name, driver="OpenFileGDB", crs="EPSG:3857", geometry_type="MultiPolygon Z")
with zipfile.ZipFile(os.path.join(d, name + ".zip"), "w") as z:
    for root, _, files in os.walk(gdb):
        for f in files:
            p = os.path.join(root, f)
            z.write(p, os.path.relpath(p, d))
`;

describe('fema-convert.py', { skip }, () => {
  let dir;
  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'fema-convert-test-'));
    await writeFile(join(dir, 'make.py'), MAKE);
    for (const [name, fema] of [['IA_Structures', '1'], ['Not_Fema', '0']]) {
      const r = py([join(dir, 'make.py'), dir, name, fema]);
      assert.equal(r.status, 0, r.stderr);
    }
  });
  after(async () => { if (dir) await rm(dir, { recursive: true, force: true }); });

  test('FEMA\'s zip → one feature a line: six fields, 2D, longitude/latitude, NaN as null', async () => {
    const out = join(dir, 'IA.geojsonl');
    const r = py([SCRIPT, join(dir, 'IA_Structures.zip'), out]);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stdout, /reprojecting EPSG:3857 -> EPSG:4326/);
    assert.match(r.stdout, /done: 3 features \(1 without geometry\)/);
    const lines = (await readFile(out, 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(lines.length, 3);
    assert.deepEqual(Object.keys(lines[0].properties), ['OCC_CLS', 'PRIM_OCC', 'SQFEET', 'IMAGE_DATE', 'LATITUDE', 'LONGITUDE'], 'no address, no height');
    assert.deepEqual(lines[0].properties, { OCC_CLS: 'Agriculture', PRIM_OCC: 'Agriculture', SQFEET: 5200.5, IMAGE_DATE: '2025-07-14', LATITUDE: 42.0001, LONGITUDE: -93.6799 });
    assert.deepEqual([lines[1].properties.SQFEET, lines[2].properties.IMAGE_DATE, lines[2].properties.LATITUDE], [null, null, null]);
    const [x, y, ...rest] = lines[0].geometry.coordinates[0][0][0];
    assert.equal(lines[0].geometry.type, 'MultiPolygon');
    assert.deepEqual(rest, [], '2D');
    assert.ok(Math.abs(x + 93.68) < 1e-9 && Math.abs(y - 42) < 1e-9, `${x},${y}`);
    assert.equal(lines[2].geometry, null);
  });
  test('a file that is not FEMA\'s is refused and leaves nothing behind', async () => {
    const out = join(dir, 'not.geojsonl');
    const r = py([SCRIPT, join(dir, 'Not_Fema.zip'), out]);
    assert.equal(r.status, 2, r.stderr + r.stdout);
    assert.match(r.stderr, /refusing: layer Not_Fema has no OCC_CLS, PRIM_OCC, SQFEET/);
    assert.equal(await stat(out).catch(() => null), null);
  });
  test('the help, and a wrong call', () => {
    assert.equal(py([SCRIPT, '--help']).status, 0);
    assert.equal(py([SCRIPT, 'only-one']).status, 2);
  });
});
