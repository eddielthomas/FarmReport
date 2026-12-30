# Zone crop-health probe (2026-12-17)

Question: can a crop-health number (NDVI) be produced for a field outline from free data, without the gateway?

Answer: yes, at prototype level. This is a probe, not app code.

- Data: Sentinel-2 L2A, public Earth Search catalogue, no account or key.
- Zones: three public demonstration shapes (50 ha circle in Kansas, 16 ha and 1 ha squares in Iowa; the two Iowa shapes share a centre). They are not true field outlines; the Kansas circle mixes crop and bare ground.
- Period: 2026-06-01 to 2026-08-31. Scenes over 60% cloud were not searched, so the gaps below include those.

| Zone | Dates found | Usable | Withheld (under 80% clear) | Longest gap |
|---|---|---|---|---|
| 50 ha | 35 | 30 | 5 | 7 days |
| 16 ha | 28 | 23 | 5 | 12 days |
| 1 ha | 28 | 22 | 6 | 12 days |

- Speed: 91 zone-dates, 2.9 s each on average, one at a time from this PC. 1,500 zones would take about 73 minutes per pass one at a time (arithmetic, not tested).
- Repeatability: eight pairs of usable dates one day apart differ by 0.000 to 0.021 in mean NDVI. This is agreement between passes, not accuracy. No field truth was used.
- Known failure: 16 ha zone, 2026-06-19, mean fell to 0.541 between 0.760 and 0.822 with 83% of pixels marked clear. Probably haze or cloud the scene mask missed (not checked by eye). A simple threshold would have raised a false alert. An alert rule needs a second confirming pass.

Run (this PC has a PROJ_LIB setting that points at PostgreSQL and breaks rasterio, so clear it for the process):

    env -u PROJ_LIB -u PROJ_DATA -u GDAL_DATA python zone_probe.py 2026-06-01 2026-08-31 zones.json probe_out.json
