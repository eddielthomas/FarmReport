# Operations command center (report-command)

Capability `report.command` (report). Built 2026-12-19, not switched on. Depends on `reports`, `buyer-portfolio` and `change-alerts` (catalogue, unchanged). No credit price in the catalogue, so it costs nothing.

## What it does

The morning view of a whole account, as of the moment it is asked for, with what needs action first:

1. Counts at the top, one per list below.
2. **New crop and weather alerts since the previous morning**: crop alerts and weather warnings opened since 6:00 AM yesterday (or, for a scheduled report, since the last scheduled one when that was earlier), whatever has happened to them since.
3. **Weather warnings, next three days**, grouped by farm.
4. **Crop alerts still open**, grouped by how long they have been open: more than a week, one to seven days, less than a day.
5. **Scans that failed in the last day.**
6. **No clear satellite reading in 21 days**: farms with fields whose newest clear reading is older than that, or that have none.
7. **Farms with no fields drawn.**

An empty list says "Nothing." A list that was not checked (not in the plan, or no current forecast) shows a dash for its count and "Not checked", never zero, and its sentence says so. No scores, risk figures or dollar amounts anywhere.

It appears as:

- the start-page panel **"This morning"** (`GET /farm/command`, everyone in the account, needs `report.command`; keeps working while paused). Each line links to its farm.
- the report kind **`command`** (account scope), made from the reports page or by a schedule. A daily schedule uses the platform's own report schedules (`POST /farm/reports/schedule {report_type:'command', cadence:'daily'}`); the email carries the six counts in words.

The stored report holds farm names only, no ids, people or notes, because outsiders read reports through shared links. When the signed-in customer opens it, each farm name links to the farm of that name if exactly one farm has it. On a shared link the names are plain text.

## How each part is made

All from the platform's own tables, read in one transaction bound to the customer (`gather.mjs`); every decision is in `rules.mjs` (pure, unit-tested). It does not use any other feature's levels.

- **Which farms:** active farms of the account, the first 500 by date added. Staff looking at an account see what its plan gives, not more.
- **The account's time zone:** the one most of its active farms use. It is shown by name ("Central Standard Time") with how many farms it stands for ("the time zone of 1 of your 3 farms (2 farms have no time zone set)"), never as a code name or as "most of your farms" when it is not. A farm's own setting counts unless it is UTC (UTC is the unset default, so it says nothing); otherwise the time zone the forecast service gave for its place. A tie goes to the farm added first. With none, UTC, and the view says "Times are in UTC, because none of your farms has a time zone set."
- **"Since the previous morning":** 6:00 AM on the day before today, on the clock of that time zone, correct across daylight-saving changes. So a report made at 7 AM covers about 25 hours, and one made at 11 PM about 41. Chosen because "the previous morning" for a report read in the morning is yesterday's; one function (`previousMorning`) to change if the owner prefers "the most recent 6 AM".
- **Scheduled runs before 6:00 AM:** a daily schedule runs at the time of day it was set up. If that is before 6:00 AM, an alert opened between that run and 6:00 AM would fall into neither day's "new" list. So a scheduled report starts "new" at the last scheduled `command` report's `as_of` when that is earlier than the previous morning and no more than 48 hours old (`windowStart`), and says so in "How this is put together". Reports made by hand and the panel always start at the previous morning.
- **Alerts:** crop alerts (`greenness-drop`, `below-minimum`) only on farms where the customer has `change-alerts`; weather warnings (`frost`, `heat`, `wind`, `rain`) only where it has `weather-alerts`. New: opened at or after the window start, any status. Still open: open or seen (ack), not weather (weather warnings are listed once, with their farm and times).
- **Order:** new alerts: still live before closed, not yet seen before seen, more severe first, newest first. Open alerts: not yet seen before seen, more severe first, waiting longest first. Weather: under way or starting soonest first (an unknown start counts as now), then more severe. Failed scans: most recent first. Readings: never read first, then oldest. No fields: by name.
- **Weather warnings, next three days:** live weather alerts whose forecast spell has not ended and starts within 72 hours. A warning whose stored times cannot be read stays listed with "times not given by the forecast"; no times are made up.
- **Failed scans:** `farm.scan` runs with status `failed` that ended in the last 24 hours, named by their catalogue name. The error text is not shown.
- **No recent reading:** only for farms where the customer has `crop-health` and that have fields. The newest stored NDVI reading with a value on any field of the farm. Cloudy passes give no reading, so every stored value is a clear pass (one later rejected as haze by the drop check is still a clear pass by the image's own cloud mask).
- **Weather covered:** a farm is checked for weather only with `weather-alerts` in its plan and a forecast fetched in the last 12 hours. With no such farm the weather count is a dash and the sentence is "Weather warnings are not checked: …". With some, "No weather warnings for the next 3 days on the N farms with a current forecast; not checked for X, Y." The scheduled email carries only these sentences, so they never claim more than was checked.
- **Lists** keep at most 200 lines each; the counts are whole and the cut is said. At most 5,000 crop and weather alerts are read (newest first). With more, the alert counts are shown as "at least" / "5,000+", and "What is missing" says the oldest open alerts may be left out.

What is not available is said in "What is missing": farms whose plan lacks crop readings, crop alerts or weather warnings; farms outside the United States (no forecast); farms never given a forecast ("We have no forecast yet for …"); farms whose newest forecast is over 12 hours old ("Weather warnings have stopped for …"); and, always, that alerts made by other features are not listed here.

## Thresholds and where they came from

All are starting points chosen for this feature, not tested on real farms:

- **6:00 AM** for "morning": the task asked for it.
- **21 days** for "no recent reading": Sentinel-2 passes a place every few days, so three weeks without one clear pass usually means long cloud or a fault. The attention feature uses the same figure.
- **3 days** ahead for weather: the platform's own weather warnings look three days ahead (`farm/weather/rules.mjs`).
- **24 hours** for failed scans; **7 days** for "open more than a week".

## Outside sources

None. This feature calls no outside service. It shows alerts the platform already made from Copernicus Sentinel-2 readings and National Weather Service forecasts; those sources are described in `docs/12_CATALOGUE_AND_SWITCHES.md`.

## Settings

None.

## Left out, and why

- **Alerts made by other features** (their own alert kinds) are not listed: the kit does not say which capability each feature's alert kinds belong to, and features may not import the platform's alert list. See "Needs from the platform".
- **A chosen delivery hour.** Platform schedules run a day after the last run, starting from when the schedule was saved, so a daily report arrives at about the time of day it was set up. The window starts at 6:00 AM yesterday, or at the last scheduled report when that was earlier.
- **The scheduled email is not ready to rely on.** The platform's scheduler asks a daily report for the past 7 days, so the email's heading, and the period stored above the report, read e.g. "Dec 12, 2026 to Dec 19, 2026" although the content is "as of now, new since 6:00 AM yesterday". Its footer link goes to `operations.html?farm=null`. Both are platform code (`farm/report-schedule.mjs`, `email/templates.mjs`) this feature may not change. The report page itself says "It is made from what we held at that moment, whatever period is shown above." 
- **Supplier and region grouping**, scores and money: not asked for, and scores and money are excluded on purpose.

## Needs from the platform

- `alertKinds()` (category → capability) exported from `kit.mjs`, so other features' alerts can be listed.
- A time of day for report schedules (for example `run_at_hour` in the account's time zone), so "every morning" arrives in the morning.
- The `farmReport` email footer links to `operations.html?farm=null` for account reports (`farm_id` is null); it should link to the reports page instead.
- A way for a report kind to say what it covers (for example `covers: 'now'` or a 1-day look-back for daily), or for `farmReport` to leave out the period heading for account "as of now" reports. Today a daily `command` email is headed with a 7-day period.
- An account-level time zone, if the owner wants one instead of "the one most farms use".
