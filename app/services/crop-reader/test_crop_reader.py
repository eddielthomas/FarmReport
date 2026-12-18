"""python -m unittest discover services/crop-reader   (no network)"""
import os
import tempfile
import unittest

import numpy as np
import crop_reader as cr
import rasterio
from rasterio.transform import from_origin
from rasterio.warp import transform_geom

CRS, X, Y = "EPSG:32615", 400000, 4650000


def square(size_m, dx=200, dy=200):
    x0, y1 = X + dx, Y - dy
    ring = [[x0, y1], [x0 + size_m, y1], [x0 + size_m, y1 - size_m], [x0, y1 - size_m], [x0, y1]]
    return transform_geom(CRS, "EPSG:4326", {"type": "Polygon", "coordinates": [ring]})


class Reader(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.n = 0

    def tearDown(self):
        self.dir.cleanup()

    def tif(self, data, res):
        self.n += 1
        path = os.path.join(self.dir.name, f"{self.n}.tif")
        with rasterio.open(path, "w", driver="GTiff", height=data.shape[0], width=data.shape[1], count=1,
                           dtype=data.dtype, crs=CRS, transform=from_origin(X, Y, res, res)) as d:
            d.write(data, 1)
        return path

    def scene(self, red=1000, nir=3000, scl=4, applied=True, nodata=0, sid="s"):
        full = lambda v, n, t: np.full((n, n), v, t) if np.isscalar(v) else v
        band = [{"scale": 0.0001, "offset": -0.1}]
        return {"id": sid, "properties": {"datetime": "2026-07-01T17:00:00Z", "earthsearch:boa_offset_applied": applied,
                                          "s2:nodata_pixel_percentage": nodata},
                "assets": {"red": {"href": self.tif(full(red, 100, "uint16"), 10), "raster:bands": band},
                           "nir": {"href": self.tif(full(nir, 100, "uint16"), 10), "raster:bands": band},
                           "scl": {"href": self.tif(full(scl, 50, "uint8"), 20)}}}

    def test_value(self):
        m = cr.measure(self.scene(), square(200))
        self.assertAlmostEqual(m["ndvi_mean"], 0.5, places=4)
        self.assertEqual(m["clear_fraction"], 1.0)
        self.assertTrue(380 <= m["pixels"] <= 420, m["pixels"])

    def test_offset_is_added_only_when_the_file_lacks_it(self):
        m = cr.measure(self.scene(red=2000, nir=4000, applied=False), square(200))
        self.assertAlmostEqual(m["ndvi_mean"], 0.5, places=4)

    def test_only_the_outline_counts(self):
        nir = np.full((100, 100), 1000, "uint16")
        nir[20:40, 20:40] = 3000  # exactly the 200 m square
        self.assertGreater(cr.measure(self.scene(nir=nir), square(200))["ndvi_mean"], 0.47)

    def test_cloud_is_left_out_then_withheld(self):
        some, most = np.full((50, 50), 4, "uint8"), np.full((50, 50), 4, "uint8")
        some[10:11, :] = 9
        most[10:15, :] = 9
        self.assertIn("ndvi_mean", cr.measure(self.scene(scl=some), square(200)))
        self.assertEqual(cr.measure(self.scene(scl=most), square(200))["reason"], "not_clear")

    def test_snow_and_shadow_are_not_clear(self):
        for code in (3, 11):
            self.assertEqual(cr.measure(self.scene(scl=code), square(200))["reason"], "not_clear")

    def test_tiny_outline(self):
        self.assertEqual(cr.measure(self.scene(), square(30))["reason"], "outline_too_small")

    def test_outline_off_the_tile_is_withheld(self):
        self.assertEqual(cr.measure(self.scene(), square(200, dx=950))["reason"], "not_clear")

    def test_second_tile_is_used_when_the_first_is_cloudy(self):
        days = cr.by_date([self.scene(sid="good", nodata=40), self.scene(scl=9, sid="cloudy", nodata=1)])
        self.assertEqual([s["id"] for s in days[0][1]], ["cloudy", "good"])
        row = cr.read_day({"id": "z", "geometry": square(200)}, *days[0])
        self.assertEqual((row["type"], row["scene_id"]), ("reading", "good"))

    def test_unreadable_file_is_an_error_not_a_number(self):
        s = self.scene()
        s["assets"]["red"]["href"] = os.path.join(self.dir.name, "missing.tif")
        self.assertEqual(cr.read_day({"id": "z", "geometry": square(200)}, "2026-07-01", [s])["type"], "error")


if __name__ == "__main__":
    unittest.main()
