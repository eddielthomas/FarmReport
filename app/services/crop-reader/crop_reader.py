"""Crop-health reader: NDVI for field outlines from free Sentinel-2 L2A images.

In  (stdin, one JSON object):
    {"start": "2026-06-01", "end": "2026-08-31", "zones": [{"id": "...", "geometry": <GeoJSON, lon/lat>}]}
Out (stdout, one JSON object per line):
    {"type":"reading","zone_id","date","acquired_at","scene_id","ndvi_mean","ndvi_median","ndvi_p10","ndvi_p90","pixels","clear_fraction"}
    {"type":"withheld","zone_id","date","scene_id","clear_fraction","reason"}
    {"type":"error","zone_id","date"?,"message"}
    {"type":"done","zones":n}

It knows nothing about customers, farms or the database, so anything that speaks the
same two formats can replace it.

NDVI = (near infrared - red) / (near infrared + red), averaged over the 10 m pixels whose
centre falls inside the outline. Pixels the image's own scene map marks as cloud, cloud
shadow, snow, saturated or empty are left out. Nothing is reported when fewer than 80% of
the outline's pixels are clear. No field measurements stand behind these numbers: they are
an index, not an accuracy-tested estimate of plant health.
"""
import json
import math
import os
import sys
from concurrent.futures import ThreadPoolExecutor

# Another install's projection files break rasterio; use the ones it ships with.
for _k in ("PROJ_LIB", "PROJ_DATA", "GDAL_DATA"):
    os.environ.pop(_k, None)
for _k, _v in {
    "GDAL_DISABLE_READDIR_ON_OPEN": "EMPTY_DIR", "AWS_NO_SIGN_REQUEST": "YES",
    "CPL_VSIL_CURL_ALLOWED_EXTENSIONS": ".tif", "GDAL_HTTP_MULTIRANGE": "YES",
    "GDAL_HTTP_MERGE_CONSECUTIVE_RANGES": "YES", "GDAL_HTTP_TIMEOUT": "60",
    "GDAL_HTTP_MAX_RETRY": "3", "GDAL_HTTP_RETRY_DELAY": "1",
}.items():
    os.environ.setdefault(_k, _v)

import numpy as np
import rasterio
import requests
from rasterio.enums import Resampling
from rasterio.features import geometry_mask
from rasterio.warp import transform_geom
from rasterio.windows import Window, bounds as window_bounds, from_bounds
from shapely.geometry import shape

SEARCH = "https://earth-search.aws.element84.com/v1/search"
NOT_CLEAR = (0, 1, 3, 8, 9, 10, 11)  # empty, saturated, cloud shadow, cloud x2, thin cloud, snow
MIN_CLEAR = 0.8
MIN_PIXELS = 25          # a quarter hectare: below this, edges dominate
MAX_SIDE = 4000          # 40 km: an outline this large is a mistake, not a field
THREADS = int(os.environ.get("CROP_READER_THREADS", "6"))


def search(geometry, start, end):
    body = {"collections": ["sentinel-2-l2a"], "intersects": geometry, "limit": 100,
            "datetime": f"{start}T00:00:00Z/{end}T23:59:59Z",
            "query": {"eo:cloud_cover": {"lt": 90}}}
    items = []
    for _ in range(20):
        r = requests.post(SEARCH, json=body, timeout=60)
        r.raise_for_status()
        page = r.json()
        items += page["features"]
        nxt = next((l for l in page.get("links", []) if l.get("rel") == "next"), None)
        if not nxt or not page["features"] or "body" not in nxt:
            return items
        body = {**body, **nxt["body"]}
    return items


def by_date(items):
    """Scenes grouped by day, fullest tile first: neighbouring tiles overlap."""
    days = {}
    for it in sorted(items, key=lambda i: i["properties"].get("s2:nodata_pixel_percentage", 0)):
        days.setdefault(it["properties"]["datetime"][:10], []).append(it)
    return sorted(days.items())


def _reflectance(asset, raw, offset_applied):
    band = (asset.get("raster:bands") or [{}])[0]
    offset = 0.0 if offset_applied else band.get("offset", 0.0)
    return raw.astype("f8") * band.get("scale", 1e-4) + offset


def measure(item, geometry):
    """One scene over one outline: statistics, or the reason there are none."""
    a = item["assets"]
    with rasterio.open(a["red"]["href"]) as ds:
        local = transform_geom("EPSG:4326", ds.crs, geometry)
        w = from_bounds(*shape(local).bounds, ds.transform)
        col, row = math.floor(w.col_off), math.floor(w.row_off)
        win = Window(col, row, math.ceil(w.col_off + w.width) - col, math.ceil(w.row_off + w.height) - row)
        if max(win.width, win.height) > MAX_SIDE:
            return {"reason": "outline_too_large", "clear_fraction": None}
        size = (int(win.height), int(win.width))
        inside = geometry_mask([local], size, ds.window_transform(win), invert=True)
        total = int(inside.sum())
        if total < MIN_PIXELS:
            return {"reason": "outline_too_small", "clear_fraction": None}
        red = ds.read(1, window=win, boundless=True, fill_value=0)
        box = window_bounds(win, ds.transform)

    def same_grid(href, how):
        with rasterio.open(href) as d:
            return d.read(1, window=from_bounds(*box, d.transform), out_shape=size,
                          boundless=True, fill_value=0, resampling=how)

    scene_map = same_grid(a["scl"]["href"], Resampling.nearest)
    clear = inside & ~np.isin(scene_map, NOT_CLEAR) & (red > 0)
    if clear.sum() < MIN_CLEAR * total:  # skip the third download
        return {"reason": "not_clear", "clear_fraction": round(float(clear.sum()) / total, 3)}
    nir = same_grid(a["nir"]["href"], Resampling.nearest)
    applied = bool(item["properties"].get("earthsearch:boa_offset_applied"))
    r, n = _reflectance(a["red"], red, applied), _reflectance(a["nir"], nir, applied)
    ok = clear & (nir > 0) & (n + r > 0)
    fraction = round(float(ok.sum()) / total, 3)
    if ok.sum() < MIN_CLEAR * total:
        return {"reason": "not_clear", "clear_fraction": fraction}
    v = (n[ok] - r[ok]) / (n[ok] + r[ok])
    p10, p50, p90 = (round(float(x), 4) for x in np.percentile(v, (10, 50, 90)))
    return {"ndvi_mean": round(float(v.mean()), 4), "ndvi_median": p50, "ndvi_p10": p10, "ndvi_p90": p90,
            "pixels": int(ok.sum()), "clear_fraction": fraction}


def read_day(zone, date, scenes):
    best, last_error = None, None
    for item in scenes:
        try:
            m = measure(item, zone["geometry"])
        except Exception as e:  # one bad file must not lose the rest of the season
            last_error = f"{type(e).__name__}: {e}"[:300]
            continue
        m["scene_id"], m["acquired_at"] = item["id"], item["properties"]["datetime"]
        if "ndvi_mean" in m:
            return {"type": "reading", "zone_id": zone["id"], "date": date, **m}
        if best is None or (m["clear_fraction"] or 0) > (best["clear_fraction"] or 0):
            best = m
    if best:
        return {"type": "withheld", "zone_id": zone["id"], "date": date, **best}
    return {"type": "error", "zone_id": zone["id"], "date": date, "message": last_error or "no scene"}


def main():
    job = json.load(sys.stdin)

    def emit(row):
        sys.stdout.write(json.dumps(row) + "\n")
        sys.stdout.flush()

    with ThreadPoolExecutor(THREADS) as pool:
        for zone in job["zones"]:
            try:
                days = by_date(search(zone["geometry"], job["start"], job["end"]))
            except Exception as e:
                emit({"type": "error", "zone_id": zone["id"], "message": f"search failed: {type(e).__name__}: {e}"[:300]})
                continue
            for row in pool.map(lambda d, z=zone: read_day(z, *d), days):
                emit(row)
    emit({"type": "done", "zones": len(job["zones"])})


if __name__ == "__main__":
    main()
    # The map library can hang while Python shuts down. Everything is printed; just leave.
    sys.stdout.flush()
    os._exit(0)
