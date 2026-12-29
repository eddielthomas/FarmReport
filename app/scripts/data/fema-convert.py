"""Turn one FEMA USA Structures file into GeoJSONSeq for load-fema-structures.mjs --file.

For a computer without GDAL's ogr2ogr. Needs Python 3.10+ with pyogrio (which brings GDAL),
shapely, pyproj, pyarrow and numpy. Run it with -E -P so a stray PYTHON* setting or the
current folder cannot change what is imported:

    python -E -P scripts/data/fema-convert.py <FEMA zip | .gdb | .gpkg> <out.geojsonl> [--layer NAME]

What it does: opens the geodatabase inside FEMA's zip (or the file given), takes its one
polygon layer, and writes one GeoJSON feature a line with the six fields the loader keeps
(OCC_CLS, PRIM_OCC, SQFEET, IMAGE_DATE, LATITUDE, LONGITUDE) and the footprint. The footprint
is made 2D, and reprojected to EPSG:4326 only when the file is in another CRS. NaN and
infinite numbers become null; dates become YYYY-MM-DD. It reads in batches of 20,000, so a
whole state is never in memory (Texas, 12.3 million buildings, took 208 s on 2026-12-28).

Exit codes: 0 done, 2 refused (not FEMA's file, no polygon layer, no CRS), 1 anything else.
Notes: docs/features/structures.md, "Loading FEMA's files".
"""
import datetime as dt
import json
import math
import sys
import time
import zipfile

FIELDS = ["OCC_CLS", "PRIM_OCC", "SQFEET", "IMAGE_DATE", "LATITUDE", "LONGITUDE"]
REQUIRED = ["OCC_CLS", "PRIM_OCC", "SQFEET"]
BATCH = 20000


class Refused(Exception):
    pass


def clean(v):
    """One attribute value -> what JSON can hold: NaN/inf -> None, dates -> YYYY-MM-DD."""
    if isinstance(v, float):
        return v if math.isfinite(v) else None
    if isinstance(v, dt.datetime):
        return v.date().isoformat()
    if isinstance(v, dt.date):
        return v.isoformat()
    return v


def source_of(path):
    """A path -> what GDAL opens. A zip must hold exactly one .gdb."""
    if not path.lower().endswith(".zip"):
        return path
    with zipfile.ZipFile(path) as zf:
        gdbs = sorted({n.split(".gdb/")[0] + ".gdb" for n in zf.namelist() if ".gdb/" in n})
    if len(gdbs) != 1:
        raise Refused(f"expected one .gdb in {path}, found {gdbs}")
    return "/vsizip/" + path.replace("\\", "/") + "/" + gdbs[0]


def pick_layer(pyogrio, src, layer):
    layers = pyogrio.list_layers(src)
    if layer:
        if layer not in [l for l, _ in layers]:
            raise Refused(f"no layer {layer}; layers: {layers.tolist()}")
        return layer
    poly = [l for l, g in layers if g and "Polygon" in str(g)]
    if len(poly) != 1:
        raise Refused(f"expected one polygon layer, found {layers.tolist()}; pass --layer")
    return poly[0]


def convert(path, out_path, layer=None, log=print):
    import numpy as np
    import pyogrio
    import pyogrio.raw
    import shapely
    from pyproj import CRS, Transformer

    src = source_of(path)
    layer = pick_layer(pyogrio, src, layer)
    info = pyogrio.read_info(src, layer=layer)
    upper = {f.upper(): f for f in info["fields"]}
    missing = [f for f in REQUIRED if f not in upper]
    if missing:
        raise Refused(f"layer {layer} has no {', '.join(missing)}. Is it FEMA's USA Structures file? fields: {list(info['fields'])}")
    cols = [upper[f] for f in FIELDS if f in upper]
    names = {upper[f]: f for f in FIELDS if f in upper}   # file's name -> FEMA's name
    if not info["crs"]:
        raise Refused(f"layer {layer} has no CRS, so it cannot be put in longitude/latitude")
    crs = CRS.from_user_input(info["crs"])
    wgs84 = CRS.from_epsg(4326)
    transformer = None if crs.equals(wgs84, ignore_axis_order=True) else Transformer.from_crs(crs, wgs84, always_xy=True)
    log(f"layer={layer} features={info['features']} crs={info['crs']} geometry={info['geometry_type']}")
    absent = [f for f in FIELDS if f not in upper]
    if absent:
        log(f"not in the file (left out): {', '.join(absent)}")
    if transformer is not None:
        log(f"reprojecting {info['crs']} -> EPSG:4326")

    def to_wgs84(xy):
        x, y = transformer.transform(xy[:, 0], xy[:, 1])
        return np.column_stack([x, y])

    t0 = time.time()
    n = nullgeom = 0
    with pyogrio.raw.open_arrow(src, layer=layer, columns=cols, batch_size=BATCH, use_pyarrow=True) as (meta, reader), \
            open(out_path, "w", encoding="utf-8", newline="\n") as out:
        gcol = meta["geometry_name"] or "wkb_geometry"
        for batch in reader:
            schema = batch.schema.names
            g = shapely.from_wkb(batch.column(schema.index(gcol)).to_numpy(zero_copy_only=False))
            g = shapely.force_2d(g)
            if transformer is not None:
                g = shapely.transform(g, to_wgs84)
            gj = shapely.to_geojson(g)
            props = {names[c]: batch.column(schema.index(c)).to_pylist() for c in cols}
            for i in range(batch.num_rows):
                geom = gj[i]
                if geom is None:
                    nullgeom += 1
                    geom = "null"
                p = {k: clean(v[i]) for k, v in props.items()}
                out.write('{"type":"Feature","properties":' + json.dumps(p, allow_nan=False) + ',"geometry":' + geom + "}\n")
            n += batch.num_rows
            if n % 500000 < BATCH:
                log(f"  {n:,} written, {time.time() - t0:.0f}s")
    log(f"done: {n:,} features ({nullgeom} without geometry) in {time.time() - t0:.0f}s -> {out_path}")
    return n


def main(argv):
    args = list(argv)
    layer = None
    if "--layer" in args:
        i = args.index("--layer")
        if i + 1 >= len(args):
            print("--layer needs a name", file=sys.stderr)
            return 2
        layer = args[i + 1]
        del args[i:i + 2]
    if len(args) != 2 or args[0] in ("-h", "--help"):
        print(__doc__)
        return 0 if args[:1] in (["-h"], ["--help"]) else 2
    try:
        convert(args[0], args[1], layer, log=lambda m: print(m, flush=True))
    except BaseException as e:
        # a half-written file must not be loaded by mistake
        try:
            import os
            os.remove(args[1])
        except OSError:
            pass
        if isinstance(e, Refused):
            print(f"refusing: {e}", file=sys.stderr)
            return 2
        raise
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
