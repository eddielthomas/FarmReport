"""Feasibility probe: crop-health numbers for field polygons from free Sentinel-2 L2A COGs.

Not app code and not gateway code. Uses public demonstration locations only.
Measures, per zone and pass: NDVI mean/median/p10/p90, valid-pixel fraction, scene date,
cloud-masked fraction, bytes-independent wall time.
"""
import json, math, os, sys, time
os.environ.setdefault("GDAL_DISABLE_READDIR_ON_OPEN", "EMPTY_DIR")
os.environ.setdefault("AWS_NO_SIGN_REQUEST", "YES")
os.environ.setdefault("GDAL_HTTP_MULTIRANGE", "YES")
os.environ.setdefault("GDAL_HTTP_MERGE_CONSECUTIVE_RANGES", "YES")
os.environ.setdefault("CPL_VSIL_CURL_ALLOWED_EXTENSIONS", ".tif")
import numpy as np, requests, rasterio
from rasterio.features import geometry_mask
from rasterio.windows import Window, from_bounds
from rasterio.warp import transform_geom, Resampling
from shapely.geometry import Point, box, mapping, shape

API = "https://earth-search.aws.element84.com/v1/search"
BAD_SCL = {0, 1, 3, 8, 9, 10, 11}   # nodata, saturated, cloud shadow, cloud med/high, cirrus, snow

def circle(lon, lat, radius_m):
    dlat = radius_m / 111320.0
    dlon = dlat / math.cos(math.radians(lat))
    pts = [(lon + dlon * math.cos(t), lat + dlat * math.sin(t)) for t in np.linspace(0, 2 * math.pi, 65)]
    return {"type": "Polygon", "coordinates": [[list(map(float, p)) for p in pts]]}

def rect(lon, lat, w_m, h_m):
    dlat = h_m / 2 / 111320.0
    dlon = w_m / 2 / 111320.0 / math.cos(math.radians(lat))
    return mapping(box(lon - dlon, lat - dlat, lon + dlon, lat + dlat))

def search(geom, start, end, max_cloud=60, limit=40):
    r = requests.post(API, json={"collections": ["sentinel-2-l2a"], "intersects": geom,
        "datetime": f"{start}T00:00:00Z/{end}T23:59:59Z",
        "query": {"eo:cloud_cover": {"lt": max_cloud}}, "limit": limit}, timeout=60)
    r.raise_for_status()
    return r.json()["features"]

def read_zone(href, geom, ref=None, nearest=False):
    with rasterio.open(href) as ds:
        g = transform_geom("EPSG:4326", ds.crs, geom)
        b = shape(g).bounds
        w0 = from_bounds(*b, ds.transform)
        c0, r0 = math.floor(w0.col_off), math.floor(w0.row_off)
        win = Window(c0, r0, math.ceil(w0.col_off + w0.width) - c0, math.ceil(w0.row_off + w0.height) - r0)
        shp = ref["shape"] if ref else (int(win.height), int(win.width))
        if ref:
            win = from_bounds(*ref["bounds"], ds.transform)
        a = ds.read(1, window=win, out_shape=shp, boundless=True, fill_value=0,
                    resampling=Resampling.nearest if nearest else Resampling.bilinear)
        if ref:
            return a, ref
        t = ds.window_transform(win)
        bounds = rasterio.windows.bounds(win, ds.transform)
        return a, {"shape": shp, "bounds": bounds, "transform": t, "geom": g}

def measure(item, geom):
    t0 = time.perf_counter()
    A = item["assets"]
    red, ref = read_zone(A["red"]["href"], geom)
    nir, _ = read_zone(A["nir"]["href"], geom, ref)
    scl, _ = read_zone(A["scl"]["href"], geom, ref, nearest=True)
    inside = geometry_mask([ref["geom"]], ref["shape"], ref["transform"], invert=True)
    band = A["red"].get("raster:bands", [{}])[0]
    scale, offset = band.get("scale", 1e-4), band.get("offset", 0.0)
    applied = item["properties"].get("earthsearch:boa_offset_applied")
    off = 0.0 if applied else offset
    r = red.astype("f8") * scale + off
    n = nir.astype("f8") * scale + off
    cloud = np.isin(scl, list(BAD_SCL))
    ok = inside & ~cloud & (red > 0) & (nir > 0) & ((n + r) > 0)
    total = int(inside.sum())
    out = {"date": item["properties"]["datetime"][:10], "id": item["id"],
           "pixels": total, "valid_fraction": round(float(ok.sum()) / total, 3) if total else None,
           "scene_cloud_pct": round(item["properties"].get("eo:cloud_cover", -1), 1),
           "boa_offset_applied": applied, "offset_meta": offset}
    if total and ok.sum() >= 0.8 * total:
        v = (n[ok] - r[ok]) / (n[ok] + r[ok])
        out.update(ndvi_mean=round(float(v.mean()), 3), ndvi_median=round(float(np.median(v)), 3),
                   p10=round(float(np.percentile(v, 10)), 3), p90=round(float(np.percentile(v, 90)), 3))
    else:
        out["withheld"] = "under 80% clear pixels"
    out["seconds"] = round(time.perf_counter() - t0, 2)
    return out

if __name__ == "__main__":
    start, end = sys.argv[1], sys.argv[2]
    zones = json.load(open(sys.argv[3]))
    res = {}
    for z in zones:
        g = circle(*z["args"]) if z["kind"] == "circle" else rect(*z["args"])
        t = time.perf_counter()
        items = search(g, start, end)
        s = time.perf_counter() - t
        # one item per date: adjacent tiles overlap
        seen = {}
        for it in sorted(items, key=lambda i: (i["properties"]["datetime"][:10], i["properties"].get("s2:nodata_pixel_percentage", 0))):
            seen.setdefault(it["properties"]["datetime"][:10], it)
        rows = []
        for it in seen.values():
            try:
                rows.append(measure(it, g))
            except Exception as e:
                rows.append({"date": it["properties"]["datetime"][:10], "error": f"{type(e).__name__}: {e}"[:200]})
        res[z["name"]] = {"search_seconds": round(s, 2), "items": len(items), "dates": len(seen), "rows": rows}
        print(f"\n{z['name']}: {len(items)} scenes, {len(seen)} dates, search {s:.1f}s")
        for r in rows:
            print("  ", {k: v for k, v in r.items() if k not in ("id",)})
    json.dump(res, open(sys.argv[4], "w"), indent=1)
