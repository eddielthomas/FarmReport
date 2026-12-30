# Add suppliers and farms from a file (`supplier-import`)

Built 2026-12-18 as part of `buyer-portfolio`, which was already built. Nothing was switched on. It works only where both `buyer-portfolio` and `farm-setup` (adding farms) are on and in the customer's plan.

**State of the tests, 2026-12-18, after review.** 41 unit tests (`app/tests/unit/supplier-import.test.mjs`) and 28 API tests (`app/tests/integration/supplier-import.test.mjs`) pass, the API tests on two runs in a row. The screens type-check. The page has not been opened in a browser.

## What it does

A buyer adds up to 500 farms at once, with their suppliers and sourcing regions, from one file. Adding them one at a time is what stops a buyer using the product.

- **The file** is a CSV, or a GeoJSON FeatureCollection whose features are farm outlines. Up to 500 rows and 2 MB.
  - Columns (CSV) or properties (GeoJSON): `supplier` and `farm name` are needed; `crops`, `acres` and `region` (the sourcing region) are optional. Names are matched without capitals, and `_` or `-` count as spaces. Also accepted: `supplier name`; `farm` or `name`; `crop`; `sourcing region`.
  - A generic `name` column gives way to `farm name` or `farm` when the file has one, and is then listed as not used. GIS files often carry a `Name` beside the farm's name. Two specific columns for one thing (say `farm` and `farm name`) refuse the file as ambiguous.
  - Other columns are named on screen as not used, and are not saved.
  - Crops in one cell are separated by `;`, `,` or `|`. A comma always separates, so a crop name cannot hold one; the page says so. In GeoJSON crops may also be a list.
- **Step 1, the check** (`POST /farm/supplier-import/check`, `{ text }`) changes nothing. It says, row by row, what would be added, what is wrong, and what to check first.
- **Step 2, the commit** (`POST /farm/supplier-import/commit`, `{ text }`) adds every row, or nothing. If any row has a problem, it answers 422 with the same row-by-row report and saves nothing. If only the plan stands in the way it answers 402 `plan_limit_reached`, exactly as when one farm too many is added by hand.
- Both need `setup` (owners, managers, and staff). A viewer gets 403.
- **The page** is `/operations.html?view=supplier-import`, with a top-bar link "Add from a file" for people with the `farm:onboard` role, where the buyer portfolio is available. Where adding farms (`farm-setup`) is not usable, the page says so in words and shows no file picker. The top-bar link can only be gated on one capability, so it still shows there.

It only adds. A supplier, region or farm already in the account is used as it is and never changed, moved or removed. Who imported, and how many farms, suppliers and regions, goes to the audit trail (`farm.supplier_import.commit`); the file itself is not kept.

## What is checked, row by row

A **problem** stops the import. A **warning** is shown ("Check: …") and does not.

| Problem | When |
|---|---|
| No farm name, no supplier | The cell is empty, or holds only spaces or invisible marks. |
| Name too long | A farm, supplier or region name over 200 letters. It is refused, not cut. |
| Looks like a formula | A farm, supplier, region or crop that starts with `=` `+` `-` or `@` (or their full-width forms). A spreadsheet would run it when the names are opened there. The same marks `data-export` neutralises. |
| Acres not a number | Anything but a number above zero, like `120`, `120.5` or `1,250.5`. `1,5` is refused: it could mean one and a half. Above 10,000,000 is refused as a typing slip. An empty cell is allowed. |
| Crops unreadable | More than 20 crops, or one longer than 120 letters. |
| Unreadable letters | The file was saved in another encoding (the U+FFFD mark). |
| Too many values | A CSV row with more values than columns: usually a name with a comma and no quotes. |
| Outline missing, not an area, not in longitude and latitude, not valid | GeoJSON only. A shape that crosses itself or does not close is not valid. The database decides validity with `ST_IsValid`, the same test as when one farm is added. A `crs` that is not longitude and latitude is refused on the file and on a single shape. |
| Outline too detailed | More than 5,000 corners in one outline. |
| Outline too large | It measures more than 10,000,000 acres: the same sanity limit as typed acres. |
| Same outline as a farm you have, or as another row | The very same corners, wherever the ring starts and whichever way it goes. Overlapping shapes are not refused. |
| Already a farm | A farm with the same name under the same supplier is already in the account. |
| Same name as a farm with no supplier | A farm with that name was added by hand, with no supplier. It is most likely this farm, so it is not added again. The page says to set its supplier on the farm's page instead, or to rename the row's farm if it is a different one. |
| Duplicate row | The same supplier and farm earlier in the file. The later row is the problem, and it names the earlier one. |
| Region differs | The row puts a supplier already in the account in another region. An import never moves a supplier. |
| Two regions for one new supplier | Rows of one new supplier name different regions. |
| Ambiguous supplier or region | The account has two with the same name. We do not guess which. |
| Over a plan limit | See below. |

| Warning | When |
|---|---|
| Same name under another supplier | The account has a farm of that name under a different supplier. Two suppliers may well each have a "Home Farm", so this does not stop the import; the buyer is told so they can decide. |

Names are compared without capitals, extra spaces, or differences in letter forms (Unicode NFKC).

A whole file is refused, with its reason, when it is not a CSV or a FeatureCollection, has no rows, has over 500, is over 2 MB, lacks the two needed columns, has two columns that could be the same thing, (GeoJSON) names a coordinate system other than longitude and latitude, or has more than 100,000 outline corners in all.

## How each number is made

- **Acres** are a farm's size only when measured from its outline on the globe (PostGIS `ST_Area` on geography), as for a farm added by hand. A row with no outline has **no size** (`total_area_ha` is NULL), exactly as a farm added by hand with no outline. Plan acre limits and per-acre plan credits (`billing/credits.mjs`) add up `total_area_ha`, so a number typed in a file must never become it.
- **Acres typed in the file** are shown beside the row ("the file says 120") and kept with the farm as a note, `custom_context.import.file_acres`. Nothing reads that note yet. They are not checked against anything but the 10,000,000 sanity limit.
- **Plan limits** are the single-farm form's own check (`overLimit` in `platform/catalogue.mjs`), run inside the same transaction after the rows are added. If they do not all fit, rows are counted in file order and the first ones that fit are kept; the rest are marked "over limit". The check and the commit run the same code; the check then undoes everything. Staff are not held to a customer's plan, as with one farm.
- Farms are saved as the single-farm form saves them: the outline as a MultiPolygon, the area and the box around it from the outline, time zone UTC, status active.

## Safety

- Text from the file is only ever data: every value reaches the database as a query parameter, and names are compared but never used as object keys. On screen it is shown as React text, which escapes it. Names that a spreadsheet would run as formulas are refused (above).
- Every statement carries `tenant_id`. Another customer's suppliers, regions, farms and outlines are invisible to the check. A tenant id in the body is ignored.
- **One import at a time per customer, without waiting.** In one server process, a second check or commit for a customer whose import is running is answered 409 `import_running` at once, before it borrows a database connection. Across processes, the transaction lock is a `pg_try_advisory_xact_lock`: if it is taken, the answer is 409 at once instead of waiting with a connection held. Before this, a few heavy checks from one account could hold all ten shared connections and stall every other customer.
- **Cost of one request is bounded**: 5,000 corners per outline, 100,000 per file, and a 30-second statement timeout inside the transaction (`store.LIMIT_MS`); a timeout answers 503 `import_took_too_long` and saves nothing.
- There is no per-user rate limit beyond the one-at-a-time rule. A customer can send checks one after another; each uses one connection at most.

## Outside sources

None.

## Thresholds and where they came from

Our own cautious choices, easy to change in `rules.mjs` (`LIMITS`) and `store.mjs` (`LIMIT_MS`):

- 500 rows and 2 MB: from the task.
- 200 letters for a name: the single-farm form's limit.
- 20 crops of at most 120 letters.
- 10,000,000 acres, for typed acres and for measured outlines: larger than any farm, so a slip is caught.
- 5,000 corners per outline: a field outline drawn by hand or traced from a map has hundreds. A review measured one 60,000-corner outline taking about 2.3 s to check on the test database.
- 100,000 corners per file: 2 MB of coordinates holds about this many anyway.
- 30 seconds for any one statement: well above the under-a-second seen for 500 outlines on the test database.

## Left out, and why

- **Changing what is there.** An import never updates or moves an existing supplier, region or farm. A row that would is refused and says so. Updating from a file is a different, riskier feature.
- **Partial imports.** A file with any problem adds nothing. This was asked for, and it means a buyer never ends up with half a file.
- **Zones.** Farms are added without zones (fields). Crop greenness is read per field, so nothing is read from space for an imported farm until its fields are drawn. The page says so.
- **Typed acres as a farm's size.** A number in the file is not measured, so it is kept only as a note. Whether typed acres should ever count toward plans or credits is a platform and billing decision, not this feature's.
- **Other formats.** No Excel, Shapefile or KML: save them as CSV or GeoJSON first. Semicolon-separated CSV is not read.
- **Projected outlines.** Only longitude and latitude (WGS 84). A file or a shape that says it is in another system is refused, not converted. A projected shape that does not say so and whose numbers happen to fall in degree range cannot be told apart.
- **Overlapping outlines** are allowed; only the very same shape is refused.
- **A template file to download** was not added; the page describes the columns.
- **A per-user rate limit** was not added; one-at-a-time per customer is what keeps other customers' requests moving.

## Settings

None.

## Decisions taken without the owner

- Importing also needs `farm-setup` to be usable, because it adds farms: where adding one farm is off, paused or not in the plan, so is this. It is not a catalogue dependency (that would need a catalogue change); the server checks it in the handler, and the page checks it before showing the file picker.
- The page is not shown while `buyer-portfolio` is paused, and the routes refuse: an import only adds.
- A farm of the same name under another supplier is a warning, not a problem: two suppliers can each have a farm of that name. A farm of the same name with no supplier is a problem: it is most likely the same farm.
- Formula-looking names are refused rather than changed, so what is saved is always what the file says.
- `overLimit` and `refuseLimit` are imported from `platform/catalogue.mjs`, not from the kit. This is the one import from outside the kit; the feature's task names it as allowed, and it keeps the limits identical to the single-farm form's. A re-export from `kit.mjs` would be tidier and is asked for in the report.
- The catalogue's wording for `buyer-portfolio` does not mention importing. Whoever approves its wording may want to add it.
