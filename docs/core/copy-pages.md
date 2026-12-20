# Public pages say only what is true today ("copy-pages")

Done 2026-12-20, wave 3. Pages: `app/index.html`, `solutions.html`, `industries.html`,
`platform.html`, `company.html`. Nothing was switched on; no price or plan changed.

## What changed

The work removed false claims, softened others, **and added new wording** in their
place. Almost every sentence on these pages is new text, because the old text described
the water-utility product. The new sentences describe what the product does, as built
and being tested: crop greenness (NDVI) per zone from free Sentinel-2 images, change
alerts on two clear passes, zone rules and quiet dates, action cards (things to check
from university extension guidance, your own value per acre), US weather warnings and
spray hours, a water-use estimate for zones where a crop and stage are chosen, US soil,
slope and crop history, reports (made when needed or sent daily, weekly or monthly;
share links that expire or can be stopped), supplier portfolio views, people limited to
one supplier, owner/manager/viewer roles, GeoJSON/CSV export and signed webhooks for
owners. The lender report and green-cover evidence are marked "being tested". Most of
this follows the wording the scouting briefing proposed; each item is backed by code,
but none has been approved by the owner for the public site (question 10 below).

Review fixes (2026-12-20). Added claims that the briefing did not propose were taken out
again: drought by sourcing region (U.S. Drought Monitor, NOAA outlook), the "morning
view", the lender report's fingerprint (it is a hash our own server computes, so it
proves less than the words said), supplier import from CSV/GeoJSON, "changes are
recorded in an audit log" (not confirmed for every change), webhooks "tried again if it
fails", and the figures "five weeks before" and "since about a week and about a month
ago". The company Privacy card named only NWS and USDA although field locations also go
to Element84 Earth Search (AWS), USGS, FEMA, NOAA and the U.S. Drought Monitor; it now
says the privacy notice is not published and to ask us (question 11). "Not yet" about
yield and money forecasts became "No" (no roadmap promise), "trusted platform" became
"platform", and the water-use estimate now says it needs the crop and stage chosen.

Removed: radar, soil moisture, flood/waterlogging/irrigation-outage detection, yield and
revenue forecasts, action ROI, disease and pest models, SMS, land-use/structure change,
"learning" and AI findings, confidence scores, EVI, Landsat, commercial imagery "on
escalation", the integration matrix (STAC, ISOBUS, MQTT…), the public findings API and its
code sample, 24/7 and on-call, self-hosting and "your cloud", data-residency choice,
SOC 2 / GDPR / GRI / SASB / GLOBALG.A.P. / ISO badges, "signed audit trail", SSO,
"Encrypted at Rest", the diligence pack, the Offer JSON-LD (Starter/Growth/Enterprise),
the four job ads and their JobPosting data, founding year, "Inc.", "group of operators",
pilots and launch partners, "All services operational", "Pilot v0.9", the RWR
"underground failures" headline, the Mission Operations / Command Center story, the
three links to `/dashboard.html`, every `<video>` mount and `marketing-videos.js` (the
clips in `public/media` are the water-utility product's), and the non-existent
`og/*.png` share images (now `brand/og-home.png`).

Said instead, plainly: we are not SOC 2 audited; each customer's data is kept apart by
row-level security; we don't forecast yield; a drop in greenness does not say why;
cloudy passes give no reading; weather, soil and crop history are US only. Solutions has
a short "Things we don't do" block.

The home FAQ and its FAQPage JSON-LD were rewritten together and are tested to match.

## Anchors

Section ids were **kept** (`leak-detection`, `physical-ai`, `integration`, `operations`,
`asset-recovery`, `infra-risk` on solutions; `command-center`, `api-integration`,
`security-compliance`, `how`, `intelligence` on platform; `careers`, `privacy`,
`security`, `terms` on company) because `contact.html` and `api/v1/email/template.mjs`
link to them and are not ours to edit. `asset-recovery` and `infra-risk` now sit on the
"no yield forecasts" and "no disease models" cards. Industries' co-op section is now
`#coops` (it was `#government`; nothing outside linked to it). Broken links to
`platform.html#data-sources` and `#detection-ai` were pointed at real sections. Renaming
the solutions ids to farm names (crop-health, supplier-portfolio, …) needs contact.html
changed in the same step.

## Rules and tests

- `app/marketing/copy-rules.mjs` — pure: `RULES` (what may not be said, each with why;
  includes usage figures such as "trusted by 300 growers", per-acre prices, the
  `unapproved` list above and `data-flows`), `claimsIn(text)` (a match passes only if
  not/no/don't… comes within eight words before it, or the sentence is a question), `readableText(html)` (visible text, meta, alt, JSON-LD strings; URLs skipped),
  FAQ readers, id/href/script readers. Not loaded by any page.
- `app/tests/unit/copy-pages.test.mjs` — the rules, then each page: no banned claim, no
  Offer/JobPosting/legalName/foundingDate/SearchAction, scripts and styles exist, no
  `<video>`, no `marketing-videos.js`, no `dashboard.html`, share image exists, FAQ =
  JSON-LD, no "not yet" beside forecasts, the Privacy card names no outside service,
  the water-use estimate says it needs a crop and stage, and every `#anchor` into these
  pages exists — read from every `app/*.html`, `public/*.txt`, `public/*.xml` and the
  email template, with `/page.html#x` and `https://report.farm/page.html#x` normalised.
- `app/tests/integration/copy-pages.test.mjs` — on a fresh database
  `/api/v1/catalogue/public` lists no plans, so the home page keeps "Prices are on the
  way"; `pricing.js` reads only fields the catalogue gives.

The word rules are a guard, not proof: a match just after a "not" passes whatever the
sentence means. Read new copy too.

## Questions only the owner can answer (removed until answered)

1. Company facts: founding year, legal entity ("Report.Farm, Inc."?), team size, whether to
   say "founder-led". Removed everywhere, including JSON-LD.
2. Pilots, partners, customers: any to name? None are claimed now.
3. Hiring: any open roles? Careers now says "no open roles listed" and points to contact.
   `careers@` and `press@report.farm`: do these mailboxes exist? Removed; only
   `ops@report.farm` is shown.
4. SOC 2 / GDPR / any audit or auditor, and is there a privacy notice, security overview
   or terms to publish? Pages say "not SOC 2 audited" and "not published here yet".
5. Support: what reply time can one person promise? Nothing is promised on these pages.
6. Deployment: will co-located or self-hosted installs ever be offered? Pages describe a
   web service only.
7. Should the 10-acre free trial (signup.html) be advertised? Not mentioned.
8. Insurers and lenders: keep these audiences before their reports are switched on? Kept,
   with the insurer section saying there is no insurer product and the lender report
   marked "being tested".
9. Is a status page planned? The static "All services operational" block was removed.
10. May the public site name these built-but-not-switched-on features: action cards
    (extension checklists, value per acre), the water-use estimate, report schedules and
    expiring share links, roles and one-supplier access, the lender report, green-cover
    evidence, GeoJSON/CSV export and signed webhooks? They are kept (the briefing proposed
    them); remove any you do not want promised. Removed until you say yes: drought by
    sourcing region, the morning view, the lender report fingerprint, supplier import,
    the audit log, webhook retries.
11. Which data flows to publish? Field geometry goes to Element84 Earth Search on AWS
    (Sentinel-2 search); a rounded position to the National Weather Service; a field
    outline to USDA; a box around the field to USGS and FEMA; county or region to the U.S.
    Drought Monitor and NOAA. The Privacy card names none of them until a full privacy
    notice exists.

## Left for other owners (not our files)

Checked 2026-12-20 with the same rules; another engineer is reworking the contact page.

- `contact.html`: "Office: Remote-first, US-based" (a company fact); nav and footer still
  say "Autonomous farm intelligence"; its footer labels `solutions.html#integration` as
  "Integrations" and `#operations` as "Reports & Alerts", but those sections are now
  "Weather warnings & water use" and "Soil, slope & crop history"; co-ops can link to
  `industries.html#coops`. "5 business days" is used there and in `templates.mjs`; these
  pages promise no reply time.
- `access.html`: "Private pilot", "v0.9 Pilot build" (pilot claims; owner question 2).
- `public/marketing-videos.js` and `public/media/*` (water-utility clips) are no longer
  loaded by these pages and could be deleted; `public/og/README.md` lists PNGs that do not
  exist.
