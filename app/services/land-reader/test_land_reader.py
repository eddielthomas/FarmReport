"""python -m unittest discover services/land-reader   (no network)"""
import math
import os
import tempfile
import unittest

import land_reader as lr
import numpy as np
import rasterio
from rasterio.transform import from_origin

M_LAT = 111_132
LAT = 42.0


def box(w, s, size=0.004):
    return {"type": "Polygon", "coordinates": [[[w, s], [w + size, s], [w + size, s + size], [w, s + size], [w, s]]]}


class Terrain(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.keep, lr.TILES = lr.TILES, os.path.join(self.dir.name, "{t}.tif")

    def tearDown(self):
        lr.TILES = self.keep
        self.dir.cleanup()

    def tile(self, name, north, height, west=-93.02, n=400, hole=False):
        """A small piece of a tile, its heights given by height(lon, lat) in metres."""
        rows, cols = np.mgrid[0:n, 0:n]
        z = height(west + (cols + .5) * lr.RES, north - (rows + .5) * lr.RES).astype("float32")
        if hole:
            z[:] = -999999
        with rasterio.open(os.path.join(self.dir.name, name + ".tif"), "w", driver="GTiff", height=n, width=n, count=1,
                           dtype="float32", crs="EPSG:4269", nodata=-999999, transform=from_origin(west, north, lr.RES, lr.RES)) as d:
            d.write(z, 1)

    def test_flat_land(self):
        self.tile("n42w094", 41.995, lambda x, y: x * 0 + 300)
        r = lr.terrain(box(-93.01, 41.98))
        self.assertEqual((r["low_m"], r["high_m"], r["slope_mean_pct"], r["slope_shares"]), (300, 300, 0, [1, 0, 0, 0, 0]))

    def test_known_slopes_north_and_east(self):
        # Seven percent each way, worked out from the ground distances.
        for f in (lambda x, y: 300 + (y - 41.98) * M_LAT * .07,
                  lambda x, y: 300 + (x + 93.01) * 111_320 * math.cos(math.radians(41.982)) * .07):
            self.tile("n42w094", 41.995, f)
            r = lr.terrain(box(-93.01, 41.98))
            self.assertAlmostEqual(r["slope_mean_pct"], 7, delta=.1)
            self.assertEqual(r["slope_shares"], [0, 0, 1, 0, 0])

    def test_field_across_two_tiles_has_no_cliff_at_the_seam(self):
        f = lambda x, y: 300 + (y - 41.98) * M_LAT * .03
        self.tile("n42w094", 42.0, f)
        self.tile("n43w094", 42.0 + 400 * lr.RES, f)
        r = lr.terrain(box(-93.01, 41.998))
        self.assertAlmostEqual(r["slope_mean_pct"], 3, delta=.1)
        self.assertEqual(r["slope_shares"][1], 1)

    def test_no_map(self):
        self.assertEqual(lr.terrain(box(2.0, 48.0))["reason"], "no_map")
        self.tile("n42w094", 41.995, lambda x, y: x * 0, hole=True)
        self.assertEqual(lr.terrain(box(-93.01, 41.98))["reason"], "no_map")

    def test_sizes(self):
        self.assertEqual(lr.terrain(box(-93.01, 41.98, .0003))["reason"], "outline_too_small")
        self.assertEqual(lr.terrain(box(-93.01, 41.0, .5))["reason"], "outline_too_large")

    def test_tile_names(self):
        self.assertEqual(list(lr.tile_names(-93.7, 41.99, -93.66, 42.02)), ["n42w094", "n43w094"])
        self.assertEqual(list(lr.tile_names(-94.01, 41.5, -93.99, 41.6)), ["n42w095", "n42w094"])


if __name__ == "__main__":
    unittest.main()
