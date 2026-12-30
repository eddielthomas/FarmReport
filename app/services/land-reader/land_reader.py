"""Land reader: height and slope for field outlines from the USGS 1/3 arc-second elevation map.

In  (stdin, one JSON object):   {"zones": [{"id": "...", "geometry": <GeoJSON, lon/lat>}]}
Out (stdout, one JSON per line):
    {"type":"terrain","zone_id","low_m","high_m","slope_mean_pct","slope_shares":[...],"pixels"}
    {"type":"withheld","zone_id","reason"}     no_map | outline_too_small | outline_too_large
    {"type":"error","zone_id","message"}
    {"type":"done","zones":n}

Like the crop reader, it knows nothing about customers, farms or the database.

Slope is the steepest rise at each 10 m pixel, from its neighbours on either side, in
percent. slope_shares is the part of the outline in each class of CLASSES. Terraces,
ditches and tile lines are smaller than a pixel and do not show.
"""
import json
import math
import os
import sys

# Another install's projection files break rasterio; use the ones it ships with.
for _k in ("PROJ_LIB", "PROJ_DATA", "GDAL_DATA"):
    os.environ.pop(_k, None)
for _k, _v in {"GDAL_DISABLE_READDIR_ON_OPEN": "EMPTY_DIR", "AWS_NO_SIGN_REQUEST": "YES",
               "CPL_VSIL_CURL_ALLOWED_EXTENSIONS": ".tif", "GDAL_HTTP_TIMEOUT": "60",
               "GDAL_HTTP_MAX_RETRY": "3", "GDAL_HTTP_RETRY_DELAY": "1"}.items():
    os.environ.setdefault(_k, _v)

import numpy as np
import rasterio
from rasterio.errors import RasterioIOError
from rasterio.features import geometry_mask
from rasterio.transform import from_origin
from rasterio.windows import from_bounds
from shapely.geometry import shape

TILES = os.environ.get("ELEVATION_TILES",
                       "https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/13/TIFF/current/{t}/USGS_13_{t}.tif")
RES = 1 / 10800                       # a third of an arc second, about 10 m
CLASSES = (2, 5, 9, 14)               # percent: 0-2, 2-5, 5-9, 9-14, over 14
MIN_PIXELS = 25
MAX_SIDE = 4000


class NoMap(Exception):
    pass


def tile_names(west, south, east, north):
    """One-degree tiles are named by their north-west corner: n42w094 covers 41-42 N, 93-94 W."""
    for lat in range(math.floor(south) + 1, math.ceil(north) + 1):
        for lon in range(math.floor(west), math.ceil(east)):
            yield f"{'n' if lat >= 0 else 's'}{abs(lat):02d}{'w' if lon < 0 else 'e'}{abs(lon):03d}"


def heights(west, north, rows, cols):
    """The heights on our own grid, which may cross from one tile to the next."""
    out = np.full((rows, cols), np.nan)
    east, south = west + cols * RES, north - rows * RES
    found = False
    for name in tile_names(west, south, east, north):
        try:
            ds = rasterio.open(TILES.format(t=name))
        except RasterioIOError as e:
            if "404" in str(e) or "No such file" in str(e) or "does not exist" in str(e):
                continue              # sea, or another country
            raise
        with ds:
            found = True
            a = ds.read(1, window=from_bounds(west, south, east, north, ds.transform), out_shape=(rows, cols),
                        boundless=True, fill_value=-999999).astype("float64")
            a[(a == ds.nodata) | (a < -500)] = np.nan
            out = np.where(np.isnan(out), a, out)
    if not found:
        raise NoMap()
    return out


def slope_pct(z, lat):
    """Percent slope; z has one extra pixel on every side of what is returned."""
    dy = RES * 111_132
    dx = RES * 111_320 * math.cos(math.radians(lat))
    gx = (z[1:-1, 2:] - z[1:-1, :-2]) / (2 * dx)
    gy = (z[2:, 1:-1] - z[:-2, 1:-1]) / (2 * dy)
    return 100 * np.hypot(gx, gy)


def terrain(geometry):
    g = shape(geometry)
    w, s, e, n = g.bounds
    west, north = math.floor(w / RES) * RES, math.ceil(n / RES) * RES
    cols, rows = math.ceil((e - west) / RES), math.ceil((north - s) / RES)
    if max(rows, cols) > MAX_SIDE:
        return {"type": "withheld", "reason": "outline_too_large"}
    if rows < 1 or cols < 1:
        return {"type": "withheld", "reason": "outline_too_small"}
    inside = geometry_mask([geometry], (rows, cols), from_origin(west, north, RES, RES), invert=True)
    if inside.sum() < MIN_PIXELS:
        return {"type": "withheld", "reason": "outline_too_small"}
    try:
        z = heights(west - RES, north + RES, rows + 2, cols + 2)
    except NoMap:
        return {"type": "withheld", "reason": "no_map"}
    slope = slope_pct(z, (s + n) / 2)
    ok = inside & np.isfinite(slope)
    if ok.sum() < 0.95 * inside.sum():
        return {"type": "withheld", "reason": "no_map"}
    v, h = slope[ok], z[1:-1, 1:-1][ok]
    counts = np.bincount(np.digitize(v, CLASSES), minlength=len(CLASSES) + 1)
    return {"type": "terrain", "low_m": round(float(h.min()), 1), "high_m": round(float(h.max()), 1),
            "slope_mean_pct": round(float(v.mean()), 1), "slope_shares": [round(float(c) / v.size, 3) for c in counts],
            "pixels": int(v.size)}


def main():
    job = json.load(sys.stdin)
    for zone in job["zones"]:
        try:
            row = terrain(zone["geometry"])
        except Exception as e:
            row = {"type": "error", "message": f"{type(e).__name__}: {e}"[:300]}
        print(json.dumps({**row, "zone_id": zone["id"]}), flush=True)
    print(json.dumps({"type": "done", "zones": len(job["zones"])}), flush=True)


if __name__ == "__main__":
    main()
    # The map library can hang while Python shuts down. Everything is printed; just leave.
    sys.stdout.flush()
    os._exit(0)
