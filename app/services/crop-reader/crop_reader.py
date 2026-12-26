"""Crop-health reader: NDVI for field outlines from free Sentinel-2 L2A images.

In  (stdin, one JSON object):
    {"start": "2026-06-01", "end": "2026-08-31", "zones": [{"id": "...", "geometry": <GeoJSON, lon/lat>}]}
Out (stdout, one JSON object per line):
    {"type":"reading","zone_id","date","acquired_at","scene_id","ndvi_mean","ndvi_median","ndvi_p10","ndvi_p90","pixels","clear_fraction"}
    {"type":"withheld","zone_id","date","scene_id","clear_fraction","reason"}
    {"type":"error","zone_id","date"?,"message"}
    {"type":"progress"}      now and then while work is getting done, so a silent reader can be told from a slow one
    {"type":"done","zones":n}

It knows nothing about customers, farms or the database, so anything that speaks the
same two formats can replace it.

NDVI = (near infrared - red) / (near infrared + red), averaged over the 10 m pixels whose
centre falls inside the outline. When more than one image covers a zone on one day, each is
measured and the clearest is kept (most usable pixels; ties to the lowest scene id). Pixels
the image's own scene map marks as cloud, cloud shadow, snow, saturated or empty are left out. So is any pixel whose red or near infrared
is the file's nodata value, saturated, or not above zero once scaled. Reflectance is the
file's value times its scale and nothing more: Earth Search's files already have the
processing baseline 04.00 offset (-0.1) taken off, even where the item's metadata still
lists it and earthsearch:boa_offset_applied is false. Taking it off a second time made dark
winter ground negative and stored NDVI far above 1 (docs/core/reader-fix.md). Every NDVI
reported is within -1..1. Nothing is reported when fewer than 80% of the outline's pixels are
clear, or fewer than 25 pixels are left. No field measurements stand behind these
numbers: they are an index, not an accuracy-tested estimate of plant health.
"""
import faulthandler
import json
import math
import os
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor

# Another install's projection files break rasterio; use the ones it ships with.
for _k in ("PROJ_LIB", "PROJ_DATA", "GDAL_DATA"):
    os.environ.pop(_k, None)
for _k, _v in {
    "GDAL_DISABLE_READDIR_ON_OPEN": "EMPTY_DIR", "AWS_NO_SIGN_REQUEST": "YES",
    "CPL_VSIL_CURL_ALLOWED_EXTENSIONS": ".tif", "GDAL_HTTP_MULTIRANGE": "YES",
    "GDAL_HTTP_MERGE_CONSECUTIVE_RANGES": "YES", "GDAL_HTTP_TIMEOUT": "60",
    "GDAL_HTTP_MAX_RETRY": "3", "GDAL_HTTP_RETRY_DELAY": "1",
    # A connection that never opens, or a transfer that stalls, is given up on instead of
    # waited on: the reader must never sit silent on one image (docs/core/reader-fix.md).
    "GDAL_HTTP_CONNECTTIMEOUT": "20", "GDAL_HTTP_LOW_SPEED_TIME": "30", "GDAL_HTTP_LOW_SPEED_LIMIT": "1",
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
# Earth Search v1 files hold reflectance x 10000 with the baseline 04.00 offset already taken
# off, whatever the item says. Measured 2026-12-21 (docs/core/reader-fix.md): the same pass
# as baseline 02.14 (no offset) and as 05.00 (flag true) has the same values, and passes
# flagged false look the same as their neighbours flagged true; most of their pixels are
# below 1000, which unshifted data cannot be. So the listed offset is never added.
OFFSET_IN_FILES = True
MIN_PIXELS = 25          # a quarter hectare: below this, edges dominate. Counted after every mask.
MAX_SIDE = 4000          # 40 km: an outline this large is a mistake, not a field
THREADS = int(os.environ.get("CROP_READER_THREADS", "6"))
SEARCH_TIMEOUT = (20, 60)  # seconds to connect, seconds between bytes
PROGRESS_EVERY = 30        # seconds: at most one progress line this often
STALL_DUMP = 240           # seconds without output: write every thread's stack to stderr

_out = threading.Lock()
_last_out = [0.0]
_live = [False]  # set by main(): measure() called from a test prints nothing


def emit(row):
    with _out:
        sys.stdout.write(json.dumps(row) + "\n")
        sys.stdout.flush()
        _last_out[0] = time.monotonic()
        # Re-armed on every line, so it only fires when nothing at all has been printed for
        # STALL_DUMP seconds; the stacks then end up in the run's error log.
        faulthandler.dump_traceback_later(STALL_DUMP, exit=False)


def progress():
    """Called whenever a piece of work finishes (a search, a file read): tells the app the
    reader is not stuck. Throttled, so it costs nothing."""
    if _live[0] and time.monotonic() - _last_out[0] >= PROGRESS_EVERY:
        emit({"type": "progress"})


def search(geometry, start, end):
    body = {"collections": ["sentinel-2-l2a"], "intersects": geometry, "limit": 100,
            "datetime": f"{start}T00:00:00Z/{end}T23:59:59Z",
            "query": {"eo:cloud_cover": {"lt": 90}}}
    items = []
    for _ in range(20):
        r = requests.post(SEARCH, json=body, timeout=SEARCH_TIMEOUT)
        r.raise_for_status()
        progress()
        page = r.json()
        items += page["features"]
        nxt = next((l for l in page.get("links", []) if l.get("rel") == "next"), None)
        if not nxt or not page["features"] or "body" not in nxt:
            return items
        body = {**body, **nxt["body"]}
    return items


def by_date(items):
    """Scenes grouped by day (UTC), fullest tile first: neighbouring tiles overlap. The order
    no longer decides which is kept (read_day measures them all), only which is read first."""
    days = {}
    for it in sorted(items, key=lambda i: i["properties"].get("s2:nodata_pixel_percentage", 0)):
        days.setdefault(it["properties"]["datetime"][:10], []).append(it)
    return sorted(days.items())


def _band(asset):
    return (asset.get("raster:bands") or [{}])[0]


def _reflectance(asset, raw, offset_applied):
    band = _band(asset)
    offset = 0.0 if offset_applied else band.get("offset", 0.0)
    return raw.astype("f8") * band.get("scale", 1e-4) + offset


def has_data(asset, raw):
    """Pixels that hold a measurement: not the file's nodata value (0 when it names none)
    and not saturated (the top of an integer file's range)."""
    nodata = _band(asset).get("nodata", 0)
    ok = np.ones(raw.shape, bool) if nodata is None else raw != nodata
    if np.issubdtype(raw.dtype, np.integer):
        ok &= raw < np.iinfo(raw.dtype).max
    return ok


def ndvi(red_asset, red_raw, nir_asset, nir_raw, offset_applied):
    """-> (valid, values). NDVI where red and near infrared both hold data and are both above
    zero after scale and offset, so the denominator is positive and every valid value lies
    within -1..1. `values` is 0 wherever `valid` is False."""
    r = _reflectance(red_asset, red_raw, offset_applied)
    n = _reflectance(nir_asset, nir_raw, offset_applied)
    valid = has_data(red_asset, red_raw) & has_data(nir_asset, nir_raw) & np.isfinite(r) & np.isfinite(n)
    valid &= (r > 0) & (n > 0)
    den = n + r
    valid &= den > 0
    values = np.zeros(den.shape, "f8")
    np.divide(n - r, den, out=values, where=valid)
    valid &= np.abs(values) <= 1  # cannot trip after the masks above; kept so no change can store an impossible value
    return valid, values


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

    progress()

    def same_grid(href, how):
        with rasterio.open(href) as d:
            out = d.read(1, window=from_bounds(*box, d.transform), out_shape=size,
                         boundless=True, fill_value=0, resampling=how)
        progress()
        return out

    scene_map = same_grid(a["scl"]["href"], Resampling.nearest)
    clear = inside & ~np.isin(scene_map, NOT_CLEAR) & has_data(a["red"], red)
    if clear.sum() < MIN_CLEAR * total:  # skip the third download
        return {"reason": "not_clear", "clear_fraction": round(float(clear.sum()) / total, 3)}
    nir = same_grid(a["nir"]["href"], Resampling.nearest)
    valid, values = ndvi(a["red"], red, a["nir"], nir, OFFSET_IN_FILES)
    ok = clear & valid
    fraction = round(float(ok.sum()) / total, 3)
    if ok.sum() < MIN_CLEAR * total:
        # Clear on the scene map, but too many pixels with no usable reflectance
        # (saturated, or not above zero): say so, rather than blame cloud.
        seen = int((clear & has_data(a["nir"], nir)).sum())
        return {"reason": "not_clear" if seen < MIN_CLEAR * total else "invalid_reflectance", "clear_fraction": fraction}
    if ok.sum() < MIN_PIXELS:
        return {"reason": "too_few_pixels", "clear_fraction": fraction, "pixels": int(ok.sum())}
    v = values[ok]
    p10, p50, p90 = (round(float(x), 4) for x in np.percentile(v, (10, 50, 90)))
    return {"ndvi_mean": round(float(v.mean()), 4), "ndvi_median": p50, "ndvi_p10": p10, "ndvi_p90": p90,
            "pixels": int(ok.sum()), "clear_fraction": fraction}


def clearest(measured):
    """The measurement kept for one zone on one day when more than one image covers it
    (neighbouring tiles overlap, and a pass can be published twice). Owner's rule of
    2026-12-22: the clearest image, meaning the most usable pixels over the zone after
    every mask; equal counts go to the lowest scene id, so the same images always give the
    same answer, whatever order the catalogue lists them in. A reading always beats a
    withheld image; among withheld ones the highest clear fraction is reported."""
    readings = [m for m in measured if "ndvi_mean" in m]
    if readings:
        return min(readings, key=lambda m: (-m["pixels"], m["scene_id"]))
    if measured:
        return min(measured, key=lambda m: (-(m["clear_fraction"] or 0), m["scene_id"]))
    return None


def read_day(zone, date, scenes):
    """Every image of the day is measured and the clearest kept (clearest()). With one image
    the reading is that image's, exactly as before."""
    measured, last_error = [], None
    for item in scenes:
        try:
            m = measure(item, zone["geometry"])
        except Exception as e:  # one bad file must not lose the rest of the season
            last_error = f"{type(e).__name__}: {e}"[:300]
            continue
        m["scene_id"], m["acquired_at"] = item["id"], item["properties"]["datetime"]
        measured.append(m)
    best = clearest(measured)
    if best and "ndvi_mean" in best:
        return {"type": "reading", "zone_id": zone["id"], "date": date, **best}
    if best:
        return {"type": "withheld", "zone_id": zone["id"], "date": date, **best}
    return {"type": "error", "zone_id": zone["id"], "date": date, "message": last_error or "no scene"}


def main():
    job = json.load(sys.stdin)
    _live[0] = True
    faulthandler.dump_traceback_later(STALL_DUMP, exit=False)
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
    faulthandler.cancel_dump_traceback_later()


if __name__ == "__main__":
    main()
    # The map library can hang while Python shuts down. Everything is printed; just leave.
    sys.stdout.flush()
    os._exit(0)
