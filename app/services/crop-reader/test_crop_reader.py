"""python -m unittest discover services/crop-reader   (no network)"""
import os
import tempfile
import unittest
import warnings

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

    def test_the_listed_offset_is_never_taken_off_again(self):
        # Earth Search's files already lack the -0.1, whatever the flag says
        # (docs/core/reader-fix.md). This test used to expect 0.5: the offset taken off twice.
        for applied in (False, True):
            m = cr.measure(self.scene(red=2000, nir=4000, applied=applied), square(200))
            self.assertAlmostEqual(m["ndvi_mean"], 0.2 / 0.6, places=4)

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

    def test_dark_winter_ground_is_read_not_pushed_below_zero(self):
        # Red 900, NIR 3000 on a pass flagged false: the old reader took 0.1 off both,
        # made red -0.01 and stored NDVI far above 1. It is 0.09 and 0.30.
        m = cr.measure(self.scene(red=900, nir=3000, applied=False), square(200))
        self.assertAlmostEqual(m["ndvi_mean"], 0.21 / 0.39, places=4)
        self.assertEqual(m["clear_fraction"], 1.0)

    def test_a_few_unusable_pixels_are_left_out_of_the_reading(self):
        nir = np.full((100, 100), 4000, "uint16")
        nir[20:22, 20:40] = 65535  # 40 of the square's 400 pixels saturated
        m = cr.measure(self.scene(red=2000, nir=nir, applied=False), square(200))
        self.assertAlmostEqual(m["ndvi_mean"], 0.2 / 0.6, places=4)    # only the valid pixels
        self.assertLessEqual(m["ndvi_p90"], 1)
        self.assertEqual(m["pixels"], self.inside(square(200)) - 40)

    def test_clear_but_unusable_is_withheld_as_invalid_reflectance(self):
        # A source whose files still carry the offset: red 900 is below zero once it is added.
        cr.OFFSET_IN_FILES = False
        try:
            m = cr.measure(self.scene(red=900, nir=3000), square(200))
        finally:
            cr.OFFSET_IN_FILES = True
        self.assertEqual((m["reason"], m["clear_fraction"]), ("invalid_reflectance", 0.0))

    def inside(self, geometry):
        return cr.measure(self.scene(), geometry)["pixels"]

    def test_fewer_than_25_valid_pixels_are_withheld(self):
        outline = square(50)  # 25 pixels: just enough on its own
        self.assertEqual(self.inside(outline), 25)
        red = np.full((100, 100), 1000, "uint16")
        red[20, 20] = 0  # one nodata pixel: 24 left, still 96% clear
        m = cr.measure(self.scene(red=red), outline)
        self.assertEqual((m["reason"], m["pixels"], m["clear_fraction"]), ("too_few_pixels", 24, 0.96))

    def test_unreadable_file_is_an_error_not_a_number(self):
        s = self.scene()
        s["assets"]["red"]["href"] = os.path.join(self.dir.name, "missing.tif")
        self.assertEqual(cr.read_day({"id": "z", "geometry": square(200)}, "2026-07-01", [s])["type"], "error")


BAND = {"raster:bands": [{"scale": 0.0001, "offset": -0.1, "nodata": 0}]}


def px(*values):
    return np.array([values], "uint16")


class Pixels(unittest.TestCase):
    """NDVI pixel by pixel, on small made-up arrays (docs/core/reader-fix.md)."""

    def ndvi(self, red, nir, applied=False, red_band=BAND, nir_band=BAND):
        with warnings.catch_warnings():
            warnings.simplefilter("error")  # no division by zero, no invalid value, anywhere
            return cr.ndvi(red_band, red, nir_band, nir, applied)

    def test_offset_is_applied_per_item(self):
        valid, v = self.ndvi(px(1500), px(4000))            # 0.05 and 0.30 once the -0.1 offset is added
        self.assertTrue(valid[0, 0])
        self.assertAlmostEqual(v[0, 0], 0.25 / 0.35, places=6)
        valid, v = self.ndvi(px(1500), px(4000), applied=True)  # the file already has it: scale only
        self.assertAlmostEqual(v[0, 0], 0.25 / 0.55, places=6)

    def test_negative_or_zero_reflectance_is_left_out(self):
        # Red 800 is -0.02 after the offset: the old reader made this pixel 1.22. Red 1000 is exactly 0.
        valid, _ = self.ndvi(px(800, 1000, 1500, 3000), px(3000, 3000, 900, 1000))
        self.assertEqual(valid.tolist(), [[False, False, False, False]])

    def test_nodata_and_saturated_are_left_out(self):
        valid, _ = self.ndvi(px(0, 2000, 65535, 2000), px(4000, 0, 4000, 65535))
        self.assertEqual(valid.tolist(), [[False, False, False, False]])
        own = {"raster:bands": [{"scale": 0.0001, "offset": -0.1, "nodata": 1234}]}
        valid, _ = self.ndvi(px(1234, 2000), px(4000, 4000), red_band=own)
        self.assertEqual(valid.tolist(), [[False, True]])

    def test_zero_denominator_is_left_out_without_dividing(self):
        valid, v = self.ndvi(px(1000), px(1000))  # both exactly 0 after the offset
        self.assertFalse(valid[0, 0])
        self.assertEqual(v[0, 0], 0.0)
        valid, v = self.ndvi(np.array([[0.0]]), np.array([[0.0]]), applied=True,
                             red_band={"raster:bands": [{"scale": 1.0, "nodata": None}]},
                             nir_band={"raster:bands": [{"scale": 1.0, "nodata": None}]})
        self.assertFalse(valid[0, 0])

    def test_every_valid_value_is_within_minus_one_and_one(self):
        rng = np.random.default_rng(7)
        red, nir = (rng.integers(0, 65536, (200, 200), dtype="uint16") for _ in range(2))
        for applied in (False, True):
            valid, v = self.ndvi(red, nir, applied)
            self.assertTrue(valid.any())
            self.assertTrue(np.all(np.abs(v[valid]) <= 1))


if __name__ == "__main__":
    unittest.main()
