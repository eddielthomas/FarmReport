# Privacy notice: draft, evidence and open decisions

The draft page is `app/privacy.html`. It carries a sticky banner "Draft for review: not yet
published. Not legal advice." and `robots: noindex,nofollow`. It is **not** live: see
"To publish" at the end. Written 2026-12-21 from a read of the code on branch
`farm/security-and-crop-health`; nothing was run.

Updated 2026-12-26 on branch `wave8/privacy-sources`, for the gateway plan item R1: new
section "Public data we use and what we send" (draft wording for the owner, with the evidence
for each source), a check of the credits shown on screen, and the line references for the
public sources read again. Again nothing was run.

Updated 2026-12-29 on branch `wave19/privacy-eox`: every outside host in the browser code, the
server code and the CSP (`api/v1/lib/hardening.mjs`, `CSP_REPORT_ONLY`) checked again against
the code (see "Outside hosts: CSP and code check" below). New since the last update: OpenFreeMap
for street maps and label fonts (CARTO, the MapLibre demo server and the OpenMapTiles font host
are gone), the OpenStreetMap tile server only on the staff HD 3D "streets" view, AWS Terrain
Tiles, Mapillary and unpkg.com on staff screens only, OSRM and Overpass behind our API, the EOX
tile cache (built, off), and the Census state outline used to choose the US imagery. Nothing
was run apart from the unit tests.

Updated 2026-12-29 on branch `wave21/hosting-privacy` (owner decisions of 2026-12-29):

- **Fonts self-hosted.** Google Fonts is gone from every page and from the CSP. Urbanist,
  Inter and JetBrains Mono are served from our own origin (`app/public/fonts/`, SIL OFL 1.1,
  licence files beside them). The Google Fonts rows below are removed; the page now says the
  fonts come from our own servers.
- **US, UK and EU.** The page now covers US state privacy laws and the UK and EU GDPR: who the
  controller is, legal bases, international transfers, the rights under each, how to ask, how
  to appeal (US) and how to complain to the ICO or an EU authority. These sections are drafted
  from the laws, not from code; every point that is legally uncertain carries a yellow
  "To confirm with a lawyer" box. See "Rights, legal bases and transfers" below.
- **No minimum age.** Owner decision: the notice states no minimum age. There was no age line
  on the page; decision 5 below is closed accordingly.

Every statement on the page is listed below with the code it rests on. Paths are under
`app/` unless they start with `docs/`. Yellow `[...]` boxes on the page are decisions for the
owner or a lawyer; they are listed in "Decisions" below.

## Evidence for each statement

### What we collect

| Page says | Evidence |
|---|---|
| Name, email, farm or business name at sign-up | `api/v1/auth-signup.mjs:17` (`{ name, email, company }`), `:45-54` (`checkSignup`), `:138-144` (tenant `display_name`, profile `email`, `display_name`) |
| Role: owner, manager or viewer | `api/v1/iam/team.mjs:29` (`TEAM_ROLES`) |
| Same details for people you invite | `api/v1/iam/team.mjs:5` (`{email, name, role}`), `:99-102`, `:124` (sent to Keycloak) |
| Each sign-in keeps IP and browser description | `api/v1/middleware/session.mjs:46-49` (`INSERT INTO iam.session (... ip, user_agent)`) |
| Farm names, outlines, parcels, zones, kinds; crops, farm types, time zone, settings | `api/v1/db/sql/200_farm_schema.sql` (`farm.farm_profile`: `name, timezone, farm_types, crops, boundaries, profiles`), `api/v1/db/sql/201_farm_zone_asset.sql` (`farm.zone`: `name, type, intent, geom`) |
| Buyers: supplier names, codes, contact details, farm outlines | `farm.supplier` (`name, external_ref, contact JSONB`) in `api/v1/db/sql/` (grep `CREATE TABLE IF NOT EXISTS farm.supplier`); bulk import `api/v1/db/sql/490_feat_supplier-import.sql:1-10` |
| Greenness readings from Sentinel-2 | `services/crop-reader/crop_reader.py:60`, `:98-113` (Sentinel-2 L2A search), `:161-206` (NDVI values) |
| Scheduled reports go only to people in the account | `api/v1/farm/report-schedule.mjs:8-10`, `:51-52` (recipients must be active users of the account) |
| Report links: 7, 30 or 90 days, no sign-in, views counted, can be stopped | `api/v1/farm/report-share.mjs:2-10`, `:21` (`DAYS = [7, 30, 90]`), `:35`, `:48` (`views, last_viewed_at`) |
| Webhook messages hold farm and zone names, alert titles and summaries | `api/v1/farm/features/webhooks/rules.mjs:247-266` (`messageFor`) |
| Assistant built, not switched on; keeps question, answer, who asked | `api/v1/db/sql/445_feat_assistant.sql:5` ("Built, not switched on"), `:11-16` (`asked_by, question, answer`) |
| Contact form fields | `contact.html:290-430` (inputs), `api/v1/contact.mjs:380-395` (`INSERT INTO public.contact_submission`) |
| Contact form IP and browser stored as they are, and put in the staff email | `api/v1/contact.mjs:162-165`, `:264-265`, `:380-391` (`ip, user_agent`); `api/v1/db/sql/103_contact.sql:21-22` (`ip INET`); `api/v1/email/notify.mjs:137-160`; `api/v1/email/templates.mjs:72-73` (IP and user agent rows in the internal email) |
| Newsletter: email and first name, double opt-in | `api/v1/contact.mjs:403-418`, confirm `:454-474` |
| Sign-up: email (plain), outcome, hashed IP | `api/v1/auth-signup.mjs:65-69` (`clientAddress`: SHA-256 of `signup:<ip>`), `:113`, `:122`, `:145` (plain email inserted); `api/v1/db/sql/350_trial_land_and_signup.sql:79-88` ("the email is kept") |
| Card check: nothing charged, card detached from our Stripe customer (not deleted from Stripe: no delete call exists; Stripe keeps the PaymentMethod and SetupIntent records), only keyed hash kept, never the card number, 12 months | `api/v1/billing/trial-card.mjs:1-9`, `:84-96` (Checkout in `mode: 'setup'`), `:139-147` (claim with `cardHash`), `:148-157` (detach); `api/v1/billing/trial-card-rules.mjs:44-48` (HMAC-SHA256 with `TRIAL_CARD_SECRET`); `api/v1/db/sql/610_trial_card.sql:1-16`, `:22-23` (12 months) |
| Trial zones kept apart, same land cannot start another trial within 12 months | `api/v1/db/sql/350_trial_land_and_signup.sql:1-13`, `:20-21` (`share 0.20, months 12`) |
| Payment on Stripe's page: card, billing address, name, tax number | `api/v1/billing/stripe.mjs:86-95` (`billing_address_collection: 'required'`, `tax_id_collection`, `automatic_tax`, `customer_update: { address, name }`) |
| We keep Stripe customer id, billing email, subscription, invoices | `api/v1/billing/stripe.mjs:74-79`; `api/v1/db/sql/310_billing_stripe.sql:22`, `:34`, `:56-71` (`billing.invoice`: number, amounts, status, period) |
| Record of actions with email, when, IP, browser; each email sent to an account member (address, subject) | `api/v1/email/notify.mjs:37-51` (`INSERT INTO iam.audit_event ... 'to', recipient, 'subject', subject`; with no account, `console.log` of `to=` instead); `api/v1/audit.mjs:6`, `:67-100` (`actor_email, ip, user_agent`); calls e.g. `auth-signup.mjs:155` (`auth.signup`), `farm/report-share.mjs:41`, `farm/features/data-export/feature.mjs:30`, `billing/trial-card.mjs:102`, `iam/close-account.mjs:59` |

### Cookies and browser storage

| Page says | Evidence |
|---|---|
| `rf.session` / `__Host-rf.session`, random, unreadable by scripts, only its hash stored, 1 day idle, 7 days max | `api/v1/middleware/session.mjs:14-15` (`MAX_AGE` 7 days, `IDLE` 1 day), `:20` (name), `:22` (hash), `:34-36` (`HttpOnly; SameSite=Lax; Secure`), `:44-51` |
| `rf.signin`, only during sign-in, 15 minutes | `api/v1/auth-oidc.mjs:25-26`, `:50` (`maxAge: 900`) |
| `rwr.access_pass`, only in passcode preview, 1 hour | `api/v1/middleware/accessGate.mjs:35`, `:40` (3600 s), `:105-108` (off unless `ACCESS_GATE=1`), `:119-131` |
| Browser storage: name, email, role; account chosen; theme; help tours; studio changes not yet saved to the server (cleared on sign-out) | `src/crm/lib/auth-store.ts:10-17`, `:31` (`clearStudioStorage` on sign-out), `:36` (`rwr.auth`); `src/crm/lib/tenant-store.ts:34`; `src/crm/lib/surface-store.ts:36`; `src/crm/components/ui/coachmark.tsx:47`; `src/crm/lib/studio-sync-core.ts` (queue held until saved) |
| Studio twins and builds: on our server for the whole account (builds only for the person who started them); kept on no farm when a farm is deleted; erased when the account is closed; in the data download since 2026-12-26 (owner decision): every twin of the account, and only the downloading owner's own builds (the `scan_job_owner` row rule is not bypassed), so builds other people started are not in any owner's download; each person in the account (any role) downloads their own builds instead (owner decision 2026-12-26, `GET /farm/data-export/mine/scan-jobs.csv`, needs no capability, so it keeps working after the studio is switched off or leaves the plan: owner decision 2026-12-26) | `api/v1/db/sql/668_feat_twin-store.sql` (tables `farm.twin`, `farm.twin_scan_job`), `669_feat_twin-store__keep-on-farm-delete.sql`, `670_feat_twin-store__scan-job-owner.sql` (builds private per person); `api/v1/farm/features/twin-store/feature.mjs`; `api/v1/iam/close-account.mjs:131-133` (erases every table with a tenant_id); the export reads farm_profile, parcel, zone, observation, alert, report, twin and twin_scan_job (`farm/features/data-export/files.mjs`, files `twins.geojson`, `scan-jobs.csv`) |
| No analytics or advertising scripts | grep of `*.html`, `src/`, `marketing/`, `public/` for Google Analytics, Tag Manager, gtag, Plausible, PostHog, Hotjar, Clarity, Segment: no hits. `marketing/site.js` sets no cookie or storage. CSP `api/v1/lib/hardening.mjs:113-119` lists no analytics host |

### Who receives data

| Page says | Evidence |
|---|---|
| Stripe: email, account short name and id, plan, acres or supplier farms | `api/v1/billing/stripe.mjs:65-71` (`email`, `name: req.tenant.slug`, `metadata: { tenant_id, tenant_slug }`), `:124` (`line_items: [{ price, quantity }]`), `:127` (`metadata: { tenant_id, plan_key, price_id, quantity }`), `:310` (subscription update with `want.quantity`); `api/v1/billing/pricing.mjs:10-12` (per_acre: quantity = acres; per_supplier_farm: quantity = farms); `subscriptions.mjs:175`, `:255` |
| Keycloak: name and email; emails a password link | `api/v1/iam/keycloak.mjs:104-109` (`username, email, firstName, lastName`), `:118-121` (`execute-actions-email`, `UPDATE_PASSWORD`) |
| Resend: address and contents of each email | `api/v1/email/send.mjs:1-30` (Resend SDK); kinds in `api/v1/email/notify.mjs:137-188` and `api/v1/email/templates.mjs` |
| Cloudflare: browser loads the check; we send the token, and the contact form's IP | `contact.html:682`, `src/crm/pages/Signup.tsx:48`; `api/v1/contact.mjs:205-221` (`remoteip`); `api/v1/auth-signup.mjs:72-82` (token only) |
| Anthropic: question, date, time zone, lookups; not names, emails, ids, notes, farm name | `api/v1/farm/features/assistant/rules.mjs:4-8`, `:19-20` (api.anthropic.com), `:41-47`; `assistant/claude.mjs:41-43` (`firstMessage(question, today, zone)`); `assistant/tools.mjs:1-10` ("Nothing here reads people... The farm's own name is never sent"), `:26-76` (the five lookups) |
| AlphaGeo: farm and zone outlines or boxes, name of the farm or asset scanned, account id, typed address or dropped pin; keeps outlines and names | `api/v1/farm/gateway.mjs:1-24` (relay; "the customer id the gateway sees is the session's"), `:86-93` (parcel endpoint), `:249-257` (pin as `{point:{lat,lon}}`), `:260-266` (typed address as `{address: q}` to `/api/gis/parcel`), `:270-284` (scan), `:289-302` ("the gateway stores the polygon in app_meta.aoi"); `api/v1/farm/gateway/rules.mjs:65-68` (`tenant_id` on scan body); `src/crm/lib/gateway-signals.ts:133` (`{ name, geom_geojson }`); `src/crm/lib/scan-jobs.ts:278` (`aoiFromGeom(geom, args.label)`); `src/crm/pages/farm/studio/StudioMap.tsx:661` (`label = selTwin?.name ?? property?.name`); `api/v1/farm/meridian.mjs:1-12` (`aoi: point|bbox|geojson`) |
| Element 84 Earth Search: zone outline; images read from AWS | `services/crop-reader/crop_reader.py:60`, `:98-101` (`"intersects": geometry`), `:164-192` (asset `href`s) |
| USDA Soil Data Access: outline | `api/v1/farm/land/sources.mjs:5-6`, `:11`, `:28-30`; `api/v1/farm/features/water-map/sources.mjs:9-10`, `:22`, `:75` |
| USDA NASS Cropland Data Layer: outline | `api/v1/farm/land/sources.mjs:12`, `:85-89` (`computeHistograms` with polygon rings) |
| USGS elevation on S3: tile and part read, not the outline | `services/land-reader/land_reader.py:37-38` (S3 tile URL), `:49-53` (tile names), `:63-71` (window read); `api/v1/farm/land/sources.mjs:5-6` |
| FEMA flood, USGS hydrography: box rounded out to about 100 m | `api/v1/farm/features/water-map/sources.mjs:9-10`, `:20-21`, `:39`, `:54` (`toFixed(3)`) |
| USGS ponds; NOAA counties: box about 100 m. Buildings (FEMA USA Structures): nothing sent, read from our own copy of FEMA's files | `api/v1/farm/features/structures/sources.mjs:1-17`, `:62` (`toFixed(3)`), `:71-96` (buildings from `platform.fema_structure`) |
| NOAA counties (regional) and Climate Prediction Center: about 1 km; Drought Monitor: county codes | `api/v1/farm/features/regional-outlook/sources.mjs:4-9`, `:19-20`, `:37`, `:51-54`, `:70` (`toFixed(2)`) |
| NWS forecast: point about 1 km | `api/v1/farm/weather/nws.mjs:1-12`, `:24` |
| NASA POWER: point about 1 km | `api/v1/farm/features/season-weather/power.mjs:61-67` |
| For most requests we identify as ReportFarm; no name, email, farm name or account id | User-agent `ReportFarm` in the Node sources (e.g. `land/sources.mjs:14`); the Python readers send library defaults, no ReportFarm agent (`services/crop-reader/crop_reader.py:104` `requests.post(SEARCH, json=body, ...)` with no headers, `:164`, `:182` `rasterio.open`; `services/land-reader/land_reader.py:63`); "No customer details are sent anywhere" `land/sources.mjs:5-6`; "Never a name, an id..." `water-map/sources.mjs:9-11`, `structures/sources.mjs:11-12`, `regional-outlook/sources.mjs:8-9` |
| Browser: EOX satellite tiles on every imagery map | `src/crm/components/farm/basemap.ts` (one tile address, used by every map) |
| Browser: USGS aerial tiles on maps of US farms at field zoom (z11 and closer) | `src/crm/components/farm/basemap.ts` (`US_IMAGERY_AREAS`, `followUsImagery`, `imageryAt`), `us-outline.ts` |
| Browser: OpenFreeMap street maps and the font files for map labels | `src/crm/components/farm/street-styles.ts` (style addresses and `MAP_GLYPHS`, `https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf`); used by `FarmMap.tsx`, `StudioMap.tsx`, the customer portal (`CustomerConsole.tsx`, `customer-scenes.ts`) and the staff maps (`docs/core/data-credits.md`, OpenFreeMap and glyph rows) |
| Browser: the US imagery choice is made in the browser from Census state outlines built into the app; nothing sent | `src/crm/components/farm/us-outline.ts` (generated offline by `scripts/data/us-imagery-outline.py` from `api/v1/farm/features/partner-shelf/us-states.json`, Census TIGERweb states already in the repo); `basemap.ts` (`US_IMAGERY_AREAS`). No call to a Census server anywhere in the app |
| EOX tile cache: built, switched off; when on, our server asks EOX for each tile once, with only the tile address | `api/v1/farm/features/eox-tiles/upstream.mjs:1-8` ("Nothing about the customer is sent: no cookie, no referrer, no account. We identify as ReportFarm"), `:18-21` (headers `user-agent: ReportFarm`, `accept` only); `rules.mjs:143` (`SWITCH = 'eox-tile-cache'`); `docs/core/eox-tile-cache.md` ("The switch": shipped as `planned`, nobody uses it) |
| Staff-only screens: OpenStreetMap tiles, AWS Terrain Tiles, unpkg.com globe pictures, Mapillary (only with a key); road directions and road lines through our API | `src/engines/hd-3d.js` (OSM tiles, "streets" option), `src/engines/map-2d.js:111` (Terrain Tiles), `:530-546` (Mapillary key, empty unless `VITE_MAPILLARY_KEY` or `window.__RWR_CONFIG__.mapillaryKey`), `:599-603` (Mapillary request: token, view box, limit); `dashboard.html:1753-1756` and `src/engines/globe-three.js:18` (unpkg textures); `dashboard.html:2931` (Mapillary viewer frame); `api/v1/lib/osm-services.mjs:1-24` (OSRM, Overpass). Who can open them: `docs/core/map-tile-terms.md` (staff only, `ops:manage`, `dashboard:view`); **to confirm** in a browser with each customer role |
| Find my farm: the typed address or dropped pin goes to our own API and our own Nominatim server (owner decision 2026-12-28), never from the browser to OpenStreetMap; the geocoder gets the query only, no visitor IP, cookie or account | `src/crm/lib/gateway-parcel.ts` (`/farm/geo/search`, `/farm/geo/reverse` through `apiGet`; after the AlphaGeo parcel lookup has no outline); `api/v1/farm/geocoder.mjs` (`upstreamUrl` sends only fixed parameters and the checked query; headers `accept` and `user-agent` only). So in most lookups the address goes to AlphaGeo and to our own geocoder |
| The fonts on our pages come from our own servers (no font service is contacted) | Every `app/*.html` page links `/fonts/fonts.css` (`app/public/fonts/fonts.css`: `@font-face` rules pointing at `/fonts/*.woff2` on our own origin); no `fonts.googleapis.com` or `fonts.gstatic.com` anywhere in `app/` (grep, 2026-12-29); the CSP has `style-src 'self' 'unsafe-inline'` and `font-src 'self' data:` only (`api/v1/lib/hardening.mjs`, `deploy/Caddyfile`); tests `tests/unit/boot-hardening.test.mjs`, `tests/integration/boot-hardening.test.mjs` |
| Staff can open your account | `api/v1/farm/features/data-export/handlers.mjs:36-39` |

### What we do not do

| Page says | Evidence |
|---|---|
| We do not sell your data | No code found that passes customer data to anyone for money. The only paid-for surface is the partner shelf: `api/v1/db/sql/450_feat_partner-shelf.sql:1-18` (no customer data in its tables), `:21` (`paid` flag), `:48` (wording); `api/v1/farm/features/partner-shelf/handlers.mjs:79-87` (counts per offer per day, no user column). Outbound data only goes where listed above. **This is a code statement, not a legal one: see decision 7.** |
| Paid placements labelled, companies told nothing, opens counted per day | same as above |
| We do not keep your card | `billing/trial-card.mjs:148-157` (detach), `trial-card-rules.mjs:1-7`; payment checkout is Stripe-hosted (`billing/stripe.mjs:86-95`) |

### Retention

| Page says | Evidence |
|---|---|
| Closed by an owner: 30 days, then erased (farms, readings, alerts, reports, uploads, unused sign-ins) | `api/v1/iam/close-account.mjs:1-12`, `:28` (`GRACE_DAYS = 30`), `:126-176` (`eraseAccountData`: every table with `tenant_id`), `:180-217` (`eraseClosed`, Keycloak users), `:220-224` (uploads) |
| Not erased: outlines and names at AlphaGeo, the Stripe customer record | `close-account.mjs:126-224` has no gateway/AOI delete and no `stripe.customers.del`; `:94-97` only cancels subscriptions; `farm/gateway.mjs:255` (gateway stores polygons in `app_meta.aoi`) |
| Backups deleted within a further 35 days (default only); last copy kept if backups stop | `scripts/ops/backup-rules.mjs:10-12` (`DEFAULT_KEEP_DAYS = 35`, "not an owner decision"), `:72-80` (`BACKUP_KEEP_DAYS` accepts 1..3650); `docs/core/backups.md:119`, `:190-229`; same words in `src/crm/components/farm/CloseAccount.tsx:28-29`, `src/crm/pages/Login.tsx:35`, `api/v1/email/templates.mjs:313` |
| Lapsed (unpaid or cancelled) plans: read-only 30 days, then closed and erased that same day (owner decision 2026-12-28; backups within a further 35 days as above) | `api/v1/iam/close-account.mjs` (`LAPSED_GRACE_DAYS = 0`, `closeLapsed`, `eraseClosed` waits for the closing email, hourly); `api/v1/db/sql/672_lapsed_erase_at_close.sql` (`iam.tenant.erase_grace_days`); `api/v1/db/sql/620_account_lifecycle.sql:141` (`closes_at`, day 30) |
| Record of actions never deleted; account name becomes "Erased account" | `api/v1/db/sql/112_audit_immutable.sql:2-5`, `:25-34`; `api/v1/iam/close-account.mjs:9-12`, `:167-173` |
| Trial land: used 12 months; not deleted | `350_trial_land_and_signup.sql:3-5`, `:20-21`, the claim check reads only the last 12 months (around `:56-60`); no `DELETE FROM platform.trial_land` anywhere; excluded from erasure `iam/close-account.mjs:127-136` |
| Card fingerprint: 12 months then deleted daily | `610_trial_card.sql:22-34`; `api/v1/index.mjs:69` (daily job) |
| Sign-in records deleted 30 days after the session ends | `api/v1/middleware/session.mjs:106-108` (`expires_at` or `revoked_at` older than 30 days); `api/server.mjs:1143` (daily) |
| Sign-up records erased with the account they created; others not dated | `api/v1/iam/close-account.mjs:203` (`DELETE FROM platform.signup WHERE tenant_id = $1`); refused and repeat rows have no `tenant_id` |
| Contact form and newsletter: no deletion date | `api/v1/db/sql/103_contact.sql:4-6` (no tenant_id, so not erased); no delete of `public.contact_submission` or `public.newsletter_subscriber` found |

### Rights and protection

| Page says | Evidence |
|---|---|
| Owners download GeoJSON and CSV, singly or zipped; everyone else in the account their own satellite builds (CSV) | `api/v1/farm/features/data-export/feature.mjs:1-14`, `:57-58` (`needs: 'owner'`), `:55-56` (`needs: 'view'`, capability `twin-objects`: own builds only, `files.mjs` `user_id = app.actor_id`) |
| Owners close by typing the name; signed out at once; plan stops, no refund | `api/v1/iam/close-account.mjs:4-7`, `:32-41`, `:71-73`; `src/crm/components/farm/CloseAccount.tsx:26-30` |
| Stop a link, remove a webhook, change schedule recipients | `farm/report-share.mjs:6`; `farm/features/webhooks/` (delete route); `farm/report-schedule.mjs:4-6` |
| Row-level security per customer | `api/v1/db/sql/210_farm_rls.sql` (referenced from `200_farm_schema.sql:12`); e.g. `445_feat_assistant.sql:33-38`, `310_billing_stripe.sql:86-97` |
| Only hashes of session and report-link codes | `middleware/session.mjs:22`, `:46-48`; `farm/report-share.mjs:9` |
| Not SOC 2 audited | `company.html:160`, `:292` (existing public wording) |

## Addresses: only inside the account's area

**Owner rule, 2026-12-29:** "For farming, address data only inside the area the user sets up the account for; none outside it." Audited and implemented on 2026-12-29 (branch `wave20/address-rule`).

**The account's area, in code** (`api/v1/farm/account-area.mjs`, `pointInAccountArea`): the land the account has put into Report.Farm, read as the signed-in person under row-level security:

- each farm's outline (`farm.farm_profile.boundaries`), or its scan box (`aoi_*`) when it has no outline yet;
- each parcel and each zone;
- each sourcing region the account has drawn (`farm.sourcing_region.geom`).

There is no margin. Someone limited to one supplier has only that supplier's land. Sign-up records no country, state or region, so a new account has **no area until its first farm is saved**; until then every point counts as outside.

**Onboarding.** Find my farm runs before the farm exists, so a strict "inside only" would leave a new account with nothing. The narrowest reading that keeps it working is this: a lookup made to set up a farm may return **where** the place is (point, box or outline, which becomes the farm being created), but never its **address** unless the place is already inside the area. Only people who may set up a farm (`farm.profile.write` or `farm:onboard`) may look up; viewers are refused (403). A dropped pin outside the area is not looked up at all; the screen gives a square at the pin to trace from. Drawing and importing a boundary are unchanged.

| Touch point | Address data it touches | Inside or outside the area | Change made (2026-12-29) |
|---|---|---|---|
| Find my farm, pin (`GET /farm/geo/reverse`, `api/v1/farm/geocoder.mjs`) | the place and address at a point, from our Nominatim | could be anywhere | Owners and managers only. A pin outside the area is never sent. An answer naming a place outside it is dropped (`withheld: outside_account_area`). The browser draws a plain pin square (`src/crm/lib/gateway-parcel.ts`) |
| Find my farm, typed address (`GET /farm/geo/search`) | the address the person typed; Nominatim's full address text and location | the farm being set up: usually outside until saved | Owners and managers only. The location is kept. `display_name` only when the place is inside, otherwise removed (`withheld: address_outside_account_area`). Re-applied to cached answers |
| Parcel lookup through AlphaGeo (`/farm/gw/parcel`, `/farm/gw/parcel-by-address`, `api/v1/farm/gateway.mjs` `parcelPost`) | `addressAtPoint`, `twinSeed.config.address`, any site address or `PROP_*` on the parcel | could be anywhere | Owners and managers only. The outline is kept. Every address-carrying key, at any depth, is removed unless the pin and the parcel's middle are inside (`address_withheld: true`). An unreadable answer is not passed on |
| FEMA USA Structures, our copy (`platform.fema_structure`) | none: six fields and the footprint | n/a | Confirmed: no `PROP_*` or `POP_*` loaded (loader, converter and table); unit test added. The rule for the coming gateway service is recorded in `docs/features/structures.md` |
| Supplier import (`features/supplier-import`) | an "address" or "zip" column in a customer's file | supplier farms | Confirmed: unknown columns are not read; only their names are said to be unused. Unit test added. No change |
| Land report for land you do not run (`report.land`) | none: outline to USDA, "near" as coordinates | n/a | Confirmed: no geocoding, no address. Unit test added. No change |
| Inherited sales screens: organisations (`sales.organization.address`, `/crm/organizations`), leads (`sales.lead.location`, `/sales/leads`) | company and lead addresses typed by Report.Farm staff | Report.Farm's own selling, not farming | Not open to farm roles: owner, manager and viewer get 403 (integration test). No change |
| Field app (`field.html`; `/field/jobs`, `JobsTab.tsx`, `JobSheet.tsx`) | a job's point (lat/lon); the screens print `address` only if a record has one | n/a | Jobs carry no address column (`field/jobs.mjs` `COLS`), so none is shown. The findings list reads `/api/detections`, an inherited relay for platform administrators only (`server.mjs`), which may carry an `address`; staff only, not changed |
| Exports and reports | farm, zone and report contents | the account's own land | No report or export reads an address; the data export holds no address. Nothing to change |

**Tests.** `tests/unit/account-area.test.mjs` (address keys, cleaning at any depth, where an answer is, FEMA, supplier import, land report, the permission). `tests/unit/geocoder.test.mjs`, "the address rule" (a pin outside never sent, an answer outside dropped, a search outside without its address, cache, a failed check). `tests/integration/address-rule.test.mjs` (the area from the database, a new account with no area, saving a first farm, someone limited to one supplier, another account, the parcel relay with every kind of address field, viewers refused, sales screens refused).

**Not covered.** The AlphaGeo gateway still receives the typed address or pin for a parcel lookup; that is sending, not showing, and is listed under "Who receives data". What the gateway keeps is the gateway's to answer. Platform-staff screens (`/api/*` legacy relays, staff CRM) are outside this rule.

## Public data we use and what we send

**DRAFT: wording for the owner to approve.** Asked for by the gateway plan, item R1. Written
2026-12-26 from a read of the code on branch `wave8/privacy-sources`; nothing was run. The
proposed wording comes first, then the evidence for each source. A terms page is given only
where this repo's code or docs already quote it; otherwise it says "terms to confirm". Nothing
here says more about a source's terms than the words quoted in those docs. `app/privacy.html`
already had a table of these services, so its section now says the same (also marked as
draft wording).

### Proposed wording

> **Public data we use and what we send**
>
> To give you facts about your land, our server looks it up in free public data, mostly from
> US government agencies: the USDA, USGS, FEMA and NOAA, and also NASA, the U.S. Drought
> Monitor and the European Union's Copernicus satellites. To look the data up, it sends your
> farm's location to these services: for some the outline of a field or of the farm, for
> others only a box or a point around it, rounded to about 100 m or about 1 km. The same goes
> for the supplier farms and sourcing regions a buyer adds. Each lookup is made only for the
> parts of Report.Farm your account uses. We do not send your name, email, farm name or
> account id. For most of these requests we identify ourselves as ReportFarm.
>
> - **USDA** (U.S. Department of Agriculture). Soil from the NRCS soil survey (SSURGO,
>   through Soil Data Access), and ten years of crop history from the NASS Cropland Data
>   Layer. Both receive the outline of each field, or of the farm when it has no fields.
> - **USGS** (U.S. Geological Survey). Height and slope from the 3D Elevation Program, and
>   streams, drainageways, ponds and lakes from the 3D Hydrography Program. For height and
>   slope we read parts of public map files: we do not send the outline, but the parts we read
>   show roughly where the land is. For water we send a box around the field or farm, rounded
>   outward to about 100 m.
> - **FEMA** (Federal Emergency Management Agency). Flood zones from the National Flood
>   Hazard Layer, which receives a box around the field, rounded outward to about 100 m.
>   Buildings come from FEMA's USA Structures (made with Oak Ridge National Laboratory): we
>   keep our own copy of FEMA's published files, so nothing is sent to anyone for them.
> - **NOAA** (National Oceanic and Atmospheric Administration). The National Weather Service
>   forecast, for the farm's centre rounded to about 1 km. County borders, for a box around a
>   farm (about 100 m) or around a buyer's sourcing region (about 1 km). The Climate
>   Prediction Center's one-month outlook, for the centre of a sourcing region rounded to
>   about 1 km.
> - **U.S. Drought Monitor** (the National Drought Mitigation Center at the University of
>   Nebraska-Lincoln, with USDA, NOAA and NASA). It receives only the codes of the counties a
>   sourcing region lies in.
> - **NASA POWER** (NASA Langley Research Center). Weather history, for the farm's point
>   rounded to about 1 km.
> - **Copernicus Sentinel-2** satellite images (European Union), found through Element 84's
>   Earth Search catalogue and read from public files on Amazon Web Services. The catalogue
>   receives the outline of each field, to find the images that cover it. We then read only
>   the parts of the image files we need.
>
> The crop water estimate is worked out from the National Weather Service forecast we already
> hold. It is an estimate, not a measurement, and nothing more is sent for it.
>
> The address you type, or the point you drop, in "Find my farm" goes to our own address
> lookup, which runs on our servers using OpenStreetMap data. It is not sent to OpenStreetMap.
>
> Your browser also contacts some services directly: EOX (Austria) for the satellite map (it sees the
> part of the map you look at), the U.S. Geological Survey for the sharper aerial map of farms in
> the United States (it sees the same), OpenFreeMap for street maps and map label fonts (it sees
> the same for street maps), and the National Weather Service
> if you open "See official warnings" (the link holds the farm's point, rounded to about
> 1 km).
>
> Our own satellite image service, AlphaGeo, is listed with the services that work for us. It
> is not public data.

"Field" in the wording is the app's zone. "Rounded outward" means the box is made larger, never
smaller, so it always holds the land.

### Evidence: each source, what we take, what we send

Server side. Paths under `app/`. "Env" is the setting that can point the call elsewhere.

| Agency or provider | What the app takes | Location data sent | Where in code | Terms page |
|---|---|---|---|---|
| **USDA NRCS** soil survey (SSURGO) through Soil Data Access, `sdmdataaccess.sc.egov.usda.gov` | Land profile: soil map units under the outline (name, share, drainage, water held, flooding, organic matter, pH, sand, clay). Water map: wet-soil ratings (hydrologic group, ponding, water table, flooding, survey edition date) | The exact outline as WKT, 6 decimals (about 0.1 m), inside an SQL query: each zone, or the farm boundary when it has no zones. The water map first simplifies it to about 1 m | `api/v1/farm/land/sources.mjs:11`, `:17-19`, `:28-43`; `api/v1/farm/features/water-map/sources.mjs:22`, `:74-97`; outlines `api/v1/farm/land/land.mjs:28-35`, `water-map/feature.mjs:32-40`. Env `SOIL_DATA_URL` | https://sdmdataaccess.sc.egov.usda.gov/Citation.htm and https://sdmdataaccess.nrcs.usda.gov/WebServiceHelp.aspx (`docs/features/report-land.md:81`, `docs/features/water-map.md:56`); commercial use marked unclear there |
| **USDA NASS** Cropland Data Layer, `pdi.scinet.usda.gov` (the image server behind CroplandCROS) | The list of years, then for each of the last ten years the pixel counts of each crop under the outline (top three kept) | The exact outline as polygon rings, 6 decimals: each zone, or the farm boundary | `api/v1/farm/land/sources.mjs:12`, `:69-98`. Env `CROP_MAP_URL` | https://www.nass.usda.gov/Research_and_Science/Cropland/sarsfaqs2.php (`docs/features/report-land.md:79`) |
| **USGS** 3D Elevation Program, 1/3 arc-second files on `prd-tnm.s3.amazonaws.com` | Heights in a window around the outline, turned into lowest, highest and slope | No outline. The names of the one-degree tiles (for example `n42w094`) and the byte ranges of the window read, which point to roughly where the land is | `services/land-reader/land_reader.py:37-38`, `:49-53`, `:63-71`; called from `api/v1/farm/land/sources.mjs:104-108`. Env `ELEVATION_TILES` | https://www.usgs.gov/faqs/what-are-terms-uselicensing-map-services-and-data-national-map (`docs/features/report-land.md:80`) |
| **USGS** 3D Hydrography Program (3DHP; filled from the older National Hydrography Dataset where not yet made), `hydro.nationalmap.gov` | Streams and drainageways (layer 50) and water bodies (layer 60): kind, name label, date, line or outline | Water map: a box around the zone, widened about 50 m and rounded outward to 3 decimals (about 100 m). Structures: a box around the farm, rounded outward to 3 decimals | `api/v1/farm/features/water-map/sources.mjs:21`, `:35-47`, `:64-71`; `water-map/rules.mjs:99-107`; `api/v1/farm/features/structures/sources.mjs:23`, `:57-68`, `:76-78`; `structures/rules.mjs:43-50`. Env `USGS_HYDRO_URL`, `STRUCTURES_WATER_URL` | https://www.usgs.gov/information-policies-and-instructions/copyrights-and-credits (`docs/features/structures.md:66`); the service's "Use Constraints: None" is quoted in `docs/features/water-map.md:55` |
| **FEMA** National Flood Hazard Layer, `hazards.fema.gov` | Flood zones (layer 28: zone, subtype, special flood hazard area) and the effective dates of the map panels (layer 3) | The same box as the water map above | `api/v1/farm/features/water-map/sources.mjs:20`, `:50-61`. Env `FEMA_NFHL_URL` | https://www.fema.gov/flood-maps/national-flood-hazard-layer and https://www.fema.gov/node/367589 (`docs/features/water-map.md:54`); checked 2026-12-28: U.S. Government Works, FEMA's own server (not Esri), commercial use allowed (`docs/core/data-credits.md`) |
| **FEMA** USA Structures (with Oak Ridge National Laboratory), **our own copy** of FEMA's state files (`platform.fema_structure`), loaded by `scripts/data/load-fema-structures.mjs` from `fema-femadata.s3.amazonaws.com` (FEMA's public bucket) once a year. Until 2026-12-28 it was asked of Esri's ArcGIS Online (`services2.arcgis.com`); that call is gone | For each building: occupancy class, main use, square feet, image date, middle point, footprint. Not addresses (not loaded) | **None**: read from our database. The loader's download sends FEMA's bucket only the file name, never anything about a customer | `api/v1/farm/features/structures/sources.mjs:71-96`; `structures/feature.mjs` (`lookBuildings`) | https://gis-fema.hub.arcgis.com/pages/usa-structures-data (FEMA's download list); CC BY 4.0 on the published item, U.S. Government Works on FEMA's record (data.gov FEMA-0209); `docs/core/data-credits.md`, decision 5 (decided) |
| **NOAA** National Weather Service forecast, `api.weather.gov` | The forecast grid and time zone for the point, then hourly temperature, humidity, wind, gusts, chance of rain and rain | The farm's centre (boundary or zones) rounded to 2 decimals (about 1 km). User agent `ReportFarm (<NWS_CONTACT>)`: our contact, not the customer's | `api/v1/farm/weather/nws.mjs:10-12`, `:22-24`; centre `api/v1/farm/weather/weather.mjs:44-49`. Env `NWS_BASE_URL`, `NWS_CONTACT` | https://www.weather.gov/disclaimer (`docs/features/irrigation-planning.md:112`, `docs/features/regional-outlook.md:67`) |
| **NOAA** NWS county borders, `mapservices.weather.noaa.gov` (`nws_reference_map` layer 2) | Which US counties are in the box. Structures asks only for the state; the regional outlook asks for county code, name, state and the outline thinned to about 500 m | Structures: the farm's box, 3 decimals (about 100 m). Regional outlook: the sourcing region's box pushed outward to 2 decimals (about 1 km) | `api/v1/farm/features/structures/sources.mjs:24-25`, `:82-84`; `api/v1/farm/features/regional-outlook/sources.mjs:20-21`, `:33-47`; `regional-outlook/rules.mjs:24-33`. Env `STRUCTURES_PLACES_URL`, `NOAA_MAPS_BASE_URL` | https://www.weather.gov/disclaimer (`docs/features/structures.md:73`) |
| **NOAA** Climate Prediction Center one-month outlooks (same NOAA host) | Temperature and rain outlook class and probability at the point | The sourcing region's centre rounded to 2 decimals | `api/v1/farm/features/regional-outlook/sources.mjs:66-76`; centre `regional-outlook/feature.mjs:58-61`. Env `NOAA_MAPS_BASE_URL` | https://www.weather.gov/disclaimer (`docs/features/regional-outlook.md:67`) |
| **U.S. Drought Monitor** statistics (National Drought Mitigation Center, University of Nebraska-Lincoln, with USDA, NOAA and NASA), `usdmdataservices.unl.edu` | Weekly share of each county in each drought class, last seven weeks | Five-digit county codes and a date range. No coordinates | `api/v1/farm/features/regional-outlook/sources.mjs:19`, `:51-61`. Env `USDM_BASE_URL` | https://droughtmonitor.unl.edu/About/Permission.aspx (`docs/features/regional-outlook.md:49`) |
| **NASA POWER** (NASA Langley Research Center), `power.larc.nasa.gov` | Daily highest and lowest temperature and rain | The farm's point rounded to 2 decimals | `api/v1/farm/features/season-weather/power.mjs:26`, `:61-69`. Env `NASA_POWER_BASE_URL` | https://registry.opendata.aws/nasa-power/ and https://power.larc.nasa.gov/docs/referencing/ (`power.mjs:4-7`, `docs/features/season-weather.md:78`, `:84`) |
| **Copernicus Sentinel-2** L2A (European Union), searched through **Element 84 Earth Search**, `earth-search.aws.element84.com/v1` | The list of scenes for the dates, then the red, near infrared and scene-classification bands, read in parts from the image files | To the catalogue: the exact zone outline (`intersects`, full precision) and the date range. To the file host: which parts of which image files are read. The file addresses come from the catalogue's answer, in practice public files on Amazon Web Services (read unsigned, `AWS_NO_SIGN_REQUEST`); no file host is written in the code | `services/crop-reader/crop_reader.py:41`, `:60`, `:98-113`, `:161-192`; zones `api/v1/farm/scans/engine.mjs:76`, `api/v1/farm/history.mjs:139`. No env: the search address is fixed in the code | Copernicus: https://sentinels.copernicus.eu/documents/247904/690755/Sentinel_Data_Legal_Notice (`docs/features/report-change.md:73`). Element 84 Earth Search: terms to confirm. Amazon Web Services file host: terms to confirm |
| **Gallipoli research data** (Bruni, Selicato, Vivaldi, Vincenzo, Vurro, Berardi; Zenodo, CC BY 4.0) | Irrigation windows, rain, water supplied and probe rises from the RF2 kit's processed `gallipoli.csv`, for the demonstration account only | Nothing. A demo loader reads the file from a local folder; the app makes no call to Zenodo | `scripts/demo/load-rf2-demo.mjs:10-12`, `:41-45`, `:246-248`, `:395` | https://creativecommons.org/licenses/by/4.0/; records https://zenodo.org/records/15745040 and https://zenodo.org/records/24192818 (`docs/core/rf2-demo-data.md:46-76`) |

From the visitor's browser (our server is not involved):

| Provider | What the app takes | Location data sent | Where in code | Terms page |
|---|---|---|---|---|
| **EOX IT Services GmbH** (Austria), EOxCloudless 2016, `tiles.maps.eox.at` (replaced Esri World Imagery 2026-12-28) | Satellite base map tiles | The tile coordinates of the area on screen (at field zoom, the farm itself) and the visitor's IP address | `src/crm/components/farm/basemap.ts`, used by every map that shows imagery (farm maps, Find my farm, Studio, twin illustration, inherited dashboard screens and engines) | Licence (CC BY 4.0) and EOX's commercial-use terms for the free 2016 endpoint read 2026-12-28: `docs/core/data-credits.md` |
| **U.S. Geological Survey** (US government), The National Map USGSImageryOnly, `basemap.nationalmap.gov` (added 2026-12-28) | Aerial imagery tiles (mostly 1 m USDA NAIP) over US farms, from zoom 11 | The tile coordinates of the area on screen (the farm itself) and the visitor's IP address. Only while the map's centre is inside the US areas in `basemap.ts` (the lower-48 outline, which runs about half a km past the land borders, and the island boxes); never for a farm outside them | `src/crm/components/farm/basemap.ts` (`followUsImagery` on every MapLibre imagery map; `imageryAt` for the twin illustration). Not used by the Cesium 3D view or the `dashboard.html` fallback globe, which keep EOX | Public domain, no restrictions, acknowledgement requested: https://www.usgs.gov/faqs/what-are-terms-uselicensing-map-services-and-data-national-map; read 2026-12-28, `docs/core/data-credits.md` |
| **OpenFreeMap**, `tiles.openfreemap.org` (replaced CARTO, the MapLibre demo server and the OpenMapTiles font host on 2026-12-29) | Street map styles, vector tiles and sprites; the font files for map labels | Street maps: the tile coordinates of the area on screen and the visitor's IP. Fonts: the IP only (font names and character ranges, no location) | `src/crm/components/farm/street-styles.ts` (styles, `MAP_GLYPHS`, `LABEL_FONT`) | Commercial use allowed, no request limit, credit required, no SLA: https://openfreemap.org/tos/ (read 2026-12-29, `docs/core/data-credits.md`, `docs/core/map-tile-terms.md`) |
| **Cloudflare Turnstile**, `challenges.cloudflare.com` | Bot check on the contact and sign-up forms | What the widget collects in the browser | `contact.html`, `src/crm/pages/Signup.tsx` | Cloudflare's own terms; cookies **to confirm** (decision 12) |

Staff-only screens (`dashboard.html` and the engines in `src/engines/`; staff roles per
`docs/core/map-tile-terms.md`, **to confirm** with each customer role in a browser):

| Provider | What the app takes | Location data sent | Where in code | Terms page |
|---|---|---|---|---|
| **OpenStreetMap tile server**, `tile.openstreetmap.org` | Raster street tiles, HD 3D globe "streets" option and its fallback only | Tile coordinates viewed, staff IP | `src/engines/hd-3d.js` | Tile usage policy, read 2026-12-29 (`data-credits.md`) |
| **Terrain Tiles** (AWS Open Data), `s3.amazonaws.com/elevation-tiles-prod` | Height tiles for 3D terrain on the staff 2D map | Tile coordinates viewed, staff IP | `src/engines/map-2d.js:111` | joerd attribution list, read 2026-12-29 (`data-credits.md`); AWS's own hosting terms not read |
| **unpkg.com** | Globe textures (three-globe example pictures) | Staff IP only; no location | `dashboard.html:1753-1756`, `src/engines/globe-three.js:18` | Not read. **Finding:** the CSP also lists unpkg.com in `script-src`, but no script is loaded from it (grep of `*.html` and `src/`), so that entry could be dropped |
| **Mapillary** (Meta), `graph.mapillary.com`, viewer frame `www.mapillary.com` | Street photo points and the photo viewer, on the staff 2D map's optional layer | The view box (rounded only by the map), our Mapillary token, staff IP. Only when a key is set; `.env.example` leaves `VITE_MAPILLARY_KEY` empty | `src/engines/map-2d.js:530-546`, `:599-603`; `dashboard.html:1485-1490`, `:2931` | **Not read: to confirm** before a key is set in production. The photos themselves come from Mapillary hosts the CSP does not list (`docs/core/boot-hardening.md:106-107`) |

Server side, not in the tables above:

| Provider | What | Sent | Where in code |
|---|---|---|---|
| **EOX**, `tiles.maps.eox.at`, from our server (EOX tile cache) | One tile per address, stored; **switched off** (catalogue row `eox-tile-cache`, shipped `planned`) | z/x/y of a tile not yet stored (where customers' maps look, but not who looks); user agent `ReportFarm`; no cookie, referrer or account | `api/v1/farm/features/eox-tiles/upstream.mjs`, `rules.mjs`; `docs/core/eox-tile-cache.md` |
| **OSRM** (road directions) | Driving route between two points, for the inherited field directions map | The two points. Production: our own OSRM (`OSRM_URL`) or nothing (straight line); the public demo router (`router.project-osrm.org`) only in development | `api/v1/lib/osm-services.mjs` |
| **Overpass** (road lines) | Road centre lines for the staff 2D map's pipe fallback | A box. Production: our own Overpass (`OVERPASS_URL`) or off; the public `overpass-api.de` only in development | `api/v1/lib/osm-services.mjs` |
| **Nominatim**, public server, development only | Address lookup when `NOMINATIM_PUBLIC_FALLBACK=1` and no `NOMINATIM_URL` | The typed address or pin, user agent with `NOMINATIM_CONTACT`; a production server refuses to start with this switch | `api/v1/farm/geocoder.mjs:17-34` |
| **FEMA's public bucket**, `fema-femadata.s3.amazonaws.com` | USA Structures state files, downloaded by our loader once a year (`--download --yes` only) | The file name only, nothing about a customer. The owner plans for the AlphaGeo gateway to host this copy later | `scripts/data/load-fema-structures.mjs`, `fema-refresh.mjs` |
| **NOAA** NWS forecast page, `forecast.weather.gov` | Nothing: a link the person may open ("See official warnings") | The farm's point rounded to 2 decimals, in the link | `api/v1/farm/weather/weather.mjs:160`; `src/crm/components/farm/WeatherPanel.tsx:74` | https://www.weather.gov/disclaimer |

Also checked:

- **AlphaGeo** (our own service, `ALPHAGEO_GATEWAY_ORIGIN`): outlines, boxes, pins, typed addresses, asset names and the account id go there (see "Who receives data"). Which public sources AlphaGeo itself then uses: not found in this code. The Meridian report call (`api/v1/farm/meridian.mjs:99`) sends a farm's box, but nothing in the app calls it today.
- **Crop water estimate**: made from the stored NWS forecast with the FAO-56 Hargreaves rule; "Nothing is fetched and no estimate is stored" (`api/v1/farm/features/irrigation-planning/feature.mjs:7-10`). The screen calls it an estimate (`src/crm/features/irrigation-planning/IrrigationPanel.tsx:89`, `:123`). The FAO book is a reference, not a data source; its terms are quoted in `docs/features/irrigation-planning.md:111`.
- **OpenET**: no call. A case-insensitive search of the app's code (`app/api`, `app/src`, `app/services`, `app/scripts`) for `openet`, `open et` and `etdata.org` finds nothing (checked 2026-12-26). It was dropped by the owner; the crop water estimate is made from the stored forecast.
- **Not found in code**: any direct call to the Copernicus Data Space or another ESA service (Sentinel-2 comes only through Earth Search); any separate National Hydrography Dataset service (only the 3DHP service above, which carries NHD where needed); any USDA source other than Soil Data Access and the Cropland Data Layer.
- Every lookup above runs only while its feature is allowed for the farm or account: `land/land.mjs:47`, `:124`; `water-map/feature.mjs:14`, `:108`; `structures/feature.mjs:13`, `:103`; `season-weather/feature.mjs:32`; `regional-outlook/feature.mjs:15`, `:52`; `weather/weather.mjs:38`, `:198`.

### Credits shown on screen (read from code, 2026-12-26)

The table is the state found by the review. The owner decided on 2026-12-26 to add the missing credits; what was added is listed under open item 20.

| Source | Shown today | Gap |
|---|---|---|
| Copernicus Sentinel-2 | The notice the legal notice asks for where data are adapted, "Contains modified Copernicus Sentinel data [Year]" (`docs/features/report-change.md:76`), is printed on the orchard panel (`src/crm/features/orchard/OrchardPanel.tsx:51`) and in the source lines of the change, growth, lender, passport, season and green-cover reports (`api/v1/farm/features/report-change/compare.mjs:187-191`, `report-growth/curve.mjs:306-308`, `report-lender/rules.mjs:187-188`, `report-passport/rules.mjs:239`, `report-season/rules.mjs:432-434`, `stewardship/report.mjs:25-26`) | **Not printed** on the crop health panel (`src/crm/components/farm/CropHealthPanel.tsx:130`), field watch (`src/crm/features/field-watch/index.tsx:124`), pasture (`src/crm/features/livestock/PasturePanel.tsx:120`) or green cover panel (`src/crm/features/stewardship/GreenCoverPanel.tsx:42`): they say "Sentinel-2" only. The executive, field, attention and command reports name "Copernicus Sentinel-2" without the notice (`api/v1/farm/report-executive-rules.mjs:141`, `report-field.mjs:102`, `features/attention/report.mjs:33`, `features/report-command/rules.mjs:252`); any stored report can be passed on by link (`api/v1/farm/report-share.mjs:1-10`). Other screens that show greenness (alerts, persistence, fix check, action cards) do not name the source |
| EOxCloudless 2016 satellite imagery (was Esri World Imagery until 2026-12-28) | "EOxCloudless https://cloudless.eox.at by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016), CC BY 4.0" on every map that shows it (`IMAGERY_ATTRIBUTION` / `IMAGERY_CREDIT`, `credit-words.ts`) | Met: `docs/core/data-credits.md` |
| USGS The National Map aerial imagery (US farms, from 2026-12-28) | "USDA, USGS The National Map: Orthoimagery. Map services and data available from U.S. Geological Survey, National Geospatial Program" while its tiles are drawn (`US_IMAGERY_ATTRIBUTION` / `US_IMAGERY_CREDIT`, `credit-words.ts`); shown beside the EOX credit when both are on screen | Met: `docs/core/data-credits.md` |
| OpenStreetMap (Nominatim) | Nothing. Find my farm says the outline is "approximate" (`src/crm/components/farm/FindMyFarm.tsx:205-209`) | **No OpenStreetMap credit** where its outline is drawn. Its terms are not quoted anywhere in this repo: terms to confirm |
| MapLibre and OpenMapTiles fonts (replaced by OpenFreeMap fonts 2026-12-29) | Nothing | Resolved: OpenFreeMap's credit covers its fonts (`data-credits.md`, glyph row) |
| USDA soil, USDA crops, USGS elevation | Land panel: "Sources: USDA Natural Resources Conservation Service, SSURGO; USDA National Agricultural Statistics Service, Cropland Data Layer; U.S. Geological Survey, National Geospatial Program." (`src/crm/components/farm/LandPanel.tsx:96`) | The panel's soil credit is shorter than the citation Soil Data Access asks for (with the date read, `docs/features/report-land.md:81`); the land report's source line follows the full citation |
| FEMA flood, USDA wet soils, USGS water | Water panel names each with its date (`src/crm/features/water-map/WaterPanel.tsx:70`, `:93`, `:114`) | None found |
| FEMA and ORNL buildings, USGS ponds, NOAA counties | Structures panel lists each with its licence and a link (`src/crm/features/structures/StructuresPanel.tsx:207-212`; `api/v1/farm/features/structures/rules.mjs:195-199`) | None found |
| U.S. Drought Monitor, NOAA | Outlook panel prints the Drought Monitor's credit word for word, and says NOAA does not endorse Report.Farm (`src/crm/features/regional-outlook/OutlookPanel.tsx:56-59`) | None found |
| NWS forecast | "Forecast from the National Weather Service, issued ..." (`src/crm/components/farm/WeatherPanel.tsx:73`) | None found (the quoted terms ask not to suggest endorsement; they ask for no notice) |
| NASA POWER | "Source: NASA POWER", linked (`src/crm/features/season-weather/index.tsx:127`) | POWER's guide asks for its reference "in any work product or publication" (`docs/features/season-weather.md:84-86`); the panel names and links it but does not print the reference sentence. Owner to decide whether a panel counts |
| Gallipoli research data (CC BY 4.0) | The RF2 screens label the farm "Public research data, an example" (for example `src/crm/features/farm-instruments/index.tsx:30`). The full credit is stored on the farm as `custom_context.citation` and sent with the farm (`api/v1/farm/farms.mjs:40`) | **No screen draws the credit, the licence link or the changes made**, which CC BY 4.0 asks for (`docs/core/rf2-demo-data.md:75-76`). Demo accounts only |

Inherited RWR screens: checked 2026-12-29 in `docs/core/map-tile-terms.md` and `docs/core/data-credits.md` (CARTO removed; OpenFreeMap, OSM tiles, Terrain Tiles, OSRM and Overpass credited or moved behind our API). Mapillary's terms are still not read.

## Every outside service: purpose and what it receives

| Service | Purpose | Called from | Receives |
|---|---|---|---|
| Stripe | Payments, Stripe Tax, trial card check, cancel on close | server (`billing/*.mjs`, `iam/close-account.mjs:88-99`) | Billing email, account slug, account id (metadata), plan key, price id, quantity (acres or supplier farms); keeps its record of the trial card check; customer types card, billing address, name, tax id on Stripe's page |
| Keycloak (`KEYCLOAK_ISSUER_URL`) | Sign-in, password setup email | server (`iam/keycloak.mjs`) and browser (OIDC redirect) | Name, email, account roles; password is typed into Keycloak, never the app |
| Resend | All app email | server (`email/send.mjs`) | Recipient address, subject, body. Contact staff notice includes all form fields, IP, user agent |
| Cloudflare Turnstile | Bot check, contact and sign-up | browser script; server verify (`contact.mjs:205-221`, `auth-signup.mjs:72-82`) | Browser data the widget collects; token; contact form also the visitor IP |
| Anthropic | Assistant (built, off) | server (`assistant/claude.mjs`) | Question, date, farm time zone, lookups: greenness by zone, alerts (farm name removed), forecast, soil/land by zone (names, acres), report kinds and dates |
| AlphaGeo gateway (`ALPHAGEO_GATEWAY_ORIGIN`) | Scans, twins, parcel lookup, Meridian report images | server (`farm/gateway.mjs`, `farm/meridian.mjs`) | Farm and zone AOIs (bbox / outline / point), the name of the farm or asset for each AOI registered for a scan, account id (`tenant_id`), typed address or dropped pin lat/lon for parcel lookup. Stores AOI polygons and names (`app_meta.aoi`); not erased on account close |
| Element 84 Earth Search + AWS S3 (Sentinel-2 COGs) | Greenness readings | server (`services/crop-reader`) | Exact zone outline (search); then range reads of public image files |
| USDA NRCS Soil Data Access | Soil, wet soils | server | Exact outline (WKT) |
| USDA NASS CDL (`pdi.scinet.usda.gov`) | Crop history | server | Exact outline (rings) |
| USGS 3DEP elevation on `prd-tnm.s3.amazonaws.com` | Height, slope | server (`services/land-reader`) | One-degree tile names, byte ranges of the read window |
| FEMA NFHL (`hazards.fema.gov`) | Flood zones | server | Box, 3 decimals (~100 m) |
| FEMA USA Structures (our own copy of FEMA's files; no outside call) | Buildings | server | None |
| USGS 3D Hydrography (`hydro.nationalmap.gov`) | Streams, ponds | server | Box, 3 decimals |
| NOAA map services (`mapservices.weather.noaa.gov`) | County borders; CPC outlook | server | Box 2 or 3 decimals; point 2 decimals |
| NWS (`api.weather.gov`) | Forecast | server | Point 2 decimals; user agent includes `NWS_CONTACT` (our contact) |
| U.S. Drought Monitor (`usdmdataservices.unl.edu`) | Drought | server | County FIPS codes |
| NASA POWER (`power.larc.nasa.gov`) | Weather history | server | Point 2 decimals |
| EOX EOxCloudless (`tiles.maps.eox.at`) | Satellite base map on every imagery map | browser | Visitor IP, tile coordinates viewed |
| USGS The National Map (`basemap.nationalmap.gov`) | Sharper aerial map over US farms, zoom 11 and closer | browser | Visitor IP, tile coordinates viewed (US only) |
| OpenFreeMap (`tiles.openfreemap.org`) | Street maps (customer portal, field maps, staff maps) and map label fonts on every map | browser | Visitor IP; tile coordinates viewed for street maps |
| National Weather Service page (`forecast.weather.gov`) | "See official warnings" link | browser, when the person opens it | Farm point, 2 decimals, in the link |
| EOX (`tiles.maps.eox.at`) from our server: EOX tile cache, **off** | Our own copy of the satellite tiles | server (`farm/features/eox-tiles/upstream.mjs`) | Tile z/x/y only, user agent `ReportFarm` |
| OSRM: our own (`OSRM_URL`); public demo router in development only | Road directions, inherited field directions map | server (`lib/osm-services.mjs`) | Two points |
| Overpass: our own (`OVERPASS_URL`); public server in development only | Road lines, staff 2D map | server (`lib/osm-services.mjs`) | A box |
| OpenStreetMap tile server (`tile.openstreetmap.org`) | HD 3D "streets" | browser, staff only | Staff IP, tiles viewed |
| Terrain Tiles on AWS (`s3.amazonaws.com/elevation-tiles-prod`) | 3D terrain, staff 2D map | browser, staff only | Staff IP, tiles viewed |
| unpkg.com | Globe textures | browser, staff only | Staff IP |
| Mapillary (`graph.mapillary.com`, `www.mapillary.com`) | Street photo layer, only with a key | browser, staff only | Staff IP, view box, our token |
| Our own Nominatim (OpenStreetMap data) | Find-my-farm address lookup, used whenever the gateway finds no outline or fails (common: no cadastral table loaded) | server (`api/v1/farm/geocoder.mjs`; our own host, `deploy/compose.yml` profile `geocoder`). In development only, with `NOMINATIM_PUBLIC_FALLBACK=1`, the public `nominatim.openstreetmap.org` from our server | Typed address, or pin lat/lon rounded to 6 places; never the visitor IP |
| ASTERRA Recover API | Inherited RWR leak ingest; dormant until `ASTERRA_*` set | server (`api/asterra-client.mjs`, `api/ingest-asterra.mjs`) | Our ASTERRA login only; pulls data in, sends no customer data. Not on the page |
| Customer-chosen webhook URLs | Webhooks feature | server (`farm/features/webhooks/send.mjs`) | Alert/report messages (see `rules.mjs:247-266`) |
| Upload object store (`MINIO_ENDPOINT`) | Uploaded files | server (`api/v1/lib/minio.mjs`; erased by `iam/close-account.mjs:220-224`) | Every file a customer uploads. Our own MinIO on the gateway machine (owner decision 2026-12-29); country: see 4. |
| Off-box backup store (`BACKUP_S3_*`) | Backups | ops script | Encrypted dumps of all data and Keycloak hashes (`docs/core/backups.md`). **Not on the page: provider not chosen.** |

Inherited (RWR) screens: since 2026-12-29 the page has a short paragraph on the staff-only
screens (OpenStreetMap tiles, Terrain Tiles, unpkg.com, Mapillary, and road directions and
lines on our own servers), with a yellow box to confirm that no customer role can open them.
The customer portal (`CustomerConsole.tsx`, `customer:view`) uses OpenFreeMap and EOX, which
the page already lists.

## Outside hosts: CSP and code check (2026-12-29)

Method: every `https://host` written in `app/src`, `app/api`, `app/services`, `app/scripts`,
`app/*.html`, `app/marketing` and `app/public` (grep, test files and example hosts left out),
every directive of `CSP_REPORT_ONLY` (`api/v1/lib/hardening.mjs:138-147`), and every
`*_URL` / `*_ORIGIN` / `*_ENDPOINT` setting in `api/v1/lib/settings-catalogue.mjs`. No page
builds a host from a variable (grep for `https://${`). Stripe, Resend and Keycloak are reached
through their SDK or a setting, not a written host.

| CSP host | Directive | Explained in |
|---|---|---|
| `challenges.cloudflare.com` | script, connect, frame | Cloudflare Turnstile (page, services table) |
| `unpkg.com` | script, img | Staff-only screens (globe textures). Nothing loads a script from it: the `script-src` entry looks unused |
| `tiles.maps.eox.at` | img, connect | EOX (page) |
| `basemap.nationalmap.gov` | img, connect | USGS aerial map (page) |
| `tiles.openfreemap.org` | img, connect | OpenFreeMap (page) |
| `tile.openstreetmap.org` | img, connect | Staff-only screens (page) |
| `s3.amazonaws.com` | img, connect | Terrain Tiles, staff-only (page) |
| `graph.mapillary.com`, `www.mapillary.com` | connect, frame | Staff-only screens, only with a key (page) |

Hosts in code and not in the CSP are all called from our server (they need no CSP entry):
the public data sources above, `api.anthropic.com` (assistant, off), `recover-api.asterra.io`
(inherited ASTERRA ingest, dormant, sends no customer data), `nominatim.openstreetmap.org`,
`router.project-osrm.org` and `overpass-api.de` (development only), `fema-femadata.s3.amazonaws.com`
(loader), `earth-search.aws.element84.com` (crop reader). Other hosts in the code are links
on pages (credits, licences, extension guides), not requests.

**Not explained in any privacy document before this update:** Mapillary (named only in
`boot-hardening.md` as a CSP entry), unpkg.com (named only as "inherited" here), AWS Terrain
Tiles and the OpenStreetMap tile server (credited in `data-credits.md` but not on the privacy
page), OpenFreeMap (not on the page's draft wording here), the EOX tile cache's server-side
call, and the Census outline (no call, but how the US imagery is chosen). Stale elsewhere:
`docs/core/boot-hardening.md:96` still lists `demotiles.maplibre.org` in `connect-src`, which
the CSP no longer has.

## Rights, legal bases and transfers (2026-12-29)

Drafted from the laws, not from the code; nothing here was checked by a lawyer. Each item is on
the page with a yellow box where the point is uncertain.

| Page says | Source of the wording |
|---|---|
| We are the controller (UK GDPR, EU GDPR); buyers' supplier data may make us a processor | UK GDPR / EU GDPR Art. 4(7), 4(8), 28. **To confirm with a lawyer** |
| UK and EU representatives, data protection officer: placeholders | Art. 27 (representative of a controller outside the UK or EU), Art. 37 (DPO). **To confirm with a lawyer** whether either is needed |
| Legal bases: contract, legal obligation, legitimate interests, consent (newsletter) | Art. 6(1)(a), (b), (c), (f). The uses are the ones listed in "What we collect" with their code above; the newsletter's double opt-in is `api/v1/contact.mjs` (confirm route) |
| No decision by automated means alone with legal or similarly significant effects | Art. 22. Alerts and reports are information for the customer; no code refuses or prices anyone automatically except the trial checks (one trial per card and per land), which a lawyer should look at |
| Transfers: Data Privacy Framework (with UK Extension) or standard contractual clauses (with UK Addendum or IDTA) | Art. 44-46; UK Data Protection Act 2018 and the UK's IDTA and Addendum. Which provider uses which: **to confirm** |
| UK/EU rights: access, correction, erasure, restriction, portability, objection, withdraw consent, Art. 22 | Art. 15-22, 7(3) |
| Answer within one month (plus two for complex requests) | Art. 12(3) |
| Complaints: ICO (ico.org.uk/make-a-complaint, 0303 123 1113); EU authority where you live, work or the problem happened (EDPB members list) | Art. 77; ICO and EDPB websites (links not opened in this task) |
| US rights: know/access, correct, delete, opt out of sale, sharing, targeted advertising and significant profiling, limit sensitive information, appeal, non-discrimination, authorised agent; 45 days plus 45 | CCPA as amended by CPRA (Cal. Civ. Code 1798.100 ff.) and the comprehensive laws of Virginia, Colorado, Connecticut, Utah, Texas, Oregon and others. Thresholds decide whether each applies: **to confirm with a lawyer** |
| CCPA categories collected in the last 12 months, sources, purposes, disclosures | Cal. Civ. Code 1798.110, 1798.130; the categories map to "What we collect" above. "Geolocation data" is the land the customer enters, not a device location: the only device-location code (`api/v1/field/location.mjs`) is inherited and refused to farm roles |
| We do not sell or share (CCPA) | Decision 7 below |
| No minimum age | Owner decision 2026-12-29 (decision 5) |

## Decisions for the owner or a lawyer

1. **Legal entity** name and address (page placeholder).
2. **Privacy contact email** (page placeholder, used twice). Existing public addresses are `ops@report.farm` and others in `contact.html:50-80`; none is named for privacy.
3. **Jurisdiction and governing law.** Decided 2026-12-29: the notice is written for the US (state privacy laws), the UK GDPR and the EU GDPR. The page now carries draft wording for legal bases, rights, appeals, the CCPA categories and "sell/share", and complaints to the ICO or an EU authority. **To confirm with a lawyer** (yellow boxes on the page): each legal basis; controller or processor for buyers' supplier data; whether a UK or EU representative (Art. 27) or a data protection officer is needed; our lead EU authority; which US state laws apply (most only above a size or data threshold) and whether to give the rights to everyone in the US anyway; the answer times; whether any farm location is "precise geolocation"; how long the record of actions may be kept; how changes are announced. Governing law is still open.
4. **International transfers.** Stripe, Resend, Cloudflare, Anthropic and AWS are outside any one country (Google is no longer contacted: fonts are self-hosted since 2026-12-29). The hosted demo runs on the same machine as the AlphaGeo gateway, with the upload store (MinIO) there too (`docs/core/hosted-demo-plan.md`); its country is a page placeholder. The page names the Data Privacy Framework (with the UK Extension) or standard contractual clauses (with the UK Addendum or IDTA) as the safeguards; **to confirm with a lawyer** per provider.
5. **Children.** Decided 2026-12-29 by the owner: the notice states **no minimum age**. No age check exists in sign-up or contact, and the page has no age line. Revisit only if the owner changes this.
6. **AlphaGeo and Stripe after closing**: confirm AlphaGeo is run by the same business, where it is hosted, and what it keeps (it stores AOI polygons and names in `app_meta.aoi`, and receives typed addresses and pins). Closing an account does not delete the AOIs at AlphaGeo or the Stripe customer record (email, billing address, name, tax id, invoices); only subscriptions are cancelled. Either build a gateway AOI delete and a Stripe customer delete in `close-account.mjs`, or keep the page's sentence saying they are not deleted.
7. **"We do not sell your data"**: true of the code read (no data passed for money; partner offers are paid placements that receive nothing about customers). A lawyer should confirm the sentence under CCPA's broad "sell/share" definitions, given the paid partner shelf and the EOX tile requests (Google Fonts is gone since 2026-12-29). The page's US section repeats it with a yellow box.
8. **Retention gaps** (page shows yellow boxes):
   - `platform.trial_land` rows are never deleted, only ignored after 12 months; they also survive account erasure by design. Decide a deletion date (a prune like `trial_card_prune`).
   - `platform.signup` rows with no account (refused, already-exists) are never deleted.
   - `public.contact_submission` (with plain IP) and `public.newsletter_subscriber` are never deleted.
   - `iam.audit_event` keeps email, IP and user agent forever, even after erasure (append-only by design). Decide whether to say "kept for N years" and add a lawful way to age it out, or keep it and justify it.
   - Backups: 35 days is only the default; `BACKUP_KEEP_DAYS` can be 1 to 3650 (`backup-rules.mjs:10-12`, `:73-80`). Confirm the production value (page box).
   - Backups: the newest dump is never pruned if backups stop (`docs/core/backups.md:205-209`). The page says so; drop that sentence if the owner prefers the shorter wording already used in the app.
9. **Newsletter unsubscribe.** The confirmation page promises "Unsubscribe any time from the footer of our emails" (`api/v1/contact.mjs:474`), but no unsubscribe route or newsletter sender exists in the code. The page says "write to [privacy contact email]" instead. Build the route or change that sentence. **Done 2026-12-29:** the sentence was changed. The confirmation page (`api/v1/contact.mjs`), the confirm email (`api/v1/email/templates.mjs`) and the contact-form checkbox (`contact.html`) now say "To leave the newsletter, write to [privacy contact email]", matching `privacy.html`. No unsubscribe route was built; replace the placeholder with the real address when it is chosen.
10. **Signup IP hash strength.** The sign-up IP is an unsalted SHA-256 of `signup:<ip>` (`auth-signup.mjs:67-68`). Any IPv4 address can be recovered by trying all of them. The page calls it "a scrambled form (a hash)", which is accurate but may suggest more protection than it gives. Consider an HMAC with a secret, like the card hash. Also: for sign-ups that create an account, the plain IP is written anyway to the record of actions (`auth-signup.mjs:154` `recordAudit` with `req.tenant` set; `audit.mjs:70`, `:86-99`), which is never deleted, so the hash protects nothing for those.
11. **Contact form IP in email.** The visitor IP and browser go into the staff notice email through Resend (`templates.mjs:72-73`). Keep, or drop from the email.
12. **Cookies set by Keycloak, Stripe and Cloudflare**: not visible in this code; list them after checking the live pages, and decide whether a cookie banner is needed where you sell (only strictly necessary cookies were found in our own code).
13. **Effective date** and how changes are announced.
14. **Inherited RWR modules** (field technician location tracking `api/v1/field/location.mjs`, field uploads with GPS `api/v1/field/uploads.mjs`, chat, sales leads/contacts) still exist and collect personal data, but are refused to Report.Farm roles (`docs/core/inherited-routes.md`). They are not on the page. Remove them, or describe them.
15. **Buyers' supplier data**: buyers enter third parties' contact details and farm outlines. Decide who is controller/processor for that data and say it (lawyer).
16. **Staff access**: the page says staff can open an account to help. Decide whether to say when, and whether that is logged.
17. **Server logs**: where they are kept and for how long. Emails sent with no account (contact form, newsletter confirmation, register/reset) print the recipient address to the server log (`email/notify.mjs:38-40`); the page does not mention logs yet.
18. **Upload store**: decided 2026-12-29: our own MinIO on the AlphaGeo gateway machine (`MINIO_ENDPOINT`, `docs/15_DEPLOYMENT.md`), so no outside provider. Its country is the server's (decision 4).
19. **Public data wording** (gateway plan R1): approve, change or shorten "Public data we use and what we send" above. The page's section says the same and carries a yellow box until approved. Decide whether to name each agency's programme, as drafted, or only the agencies.
20. **Credits on screen**: done (owner decision 2026-12-26). Paths are under `app/`. The words are in one place, `src/crm/components/farm/credit-words.ts`, drawn by `src/crm/components/farm/Credits.tsx` (muted 11px text, both themes); the report rule is `api/v1/farm/copernicus-notice.mjs`. Tested in `tests/unit/screen-credits.test.mjs` and `tests/integration/field-report.test.mjs`.
    - **Copernicus**, "Contains modified Copernicus Sentinel data [years]", the years taken from the readings shown (oldest first, each once; no notice when no reading has a date, never a fixed year). Panels: crop health `src/crm/components/farm/CropHealthPanel.tsx:139`, field watch `src/crm/features/field-watch/index.tsx:135`, pasture `src/crm/features/livestock/PasturePanel.tsx:125`, green cover `src/crm/features/stewardship/GreenCoverPanel.tsx:64`. Report source lines, built on the server, so stored, shared and printed reports carry it: executive `api/v1/farm/report-executive-rules.mjs:142` (passes in the period), field `api/v1/farm/report-field.mjs:103` (readings drawn), attention `api/v1/farm/features/attention/report.mjs:34` (each field's newest reading), command `api/v1/farm/features/report-command/rules.mjs:254` (each farm's newest reading). Reports stored before this change keep their old source lines: they are never recalculated.
    - **EOX** (satellite imagery) on the twin illustration, in its caption: `IMAGERY_CREDIT` (`src/crm/components/farm/studio/ParcelCutaway.tsx`), the same words as the farm map. For a US farm the top is USGS aerial imagery and the caption carries `US_IMAGERY_CREDIT` instead (both credits if a USGS tile failed and EOX filled it; `imageryCredit` in `basemap.ts`). Not drawn when the browser cannot draw the illustration (no imagery then).
    - **USGS** (aerial imagery, US farms) on every MapLibre imagery map through the map's credit control, which lists it only while its layer is drawn (zoom 11 and closer, centre in the US areas).
    - **OpenStreetMap** where Find my farm shows an outline from it: "Outline from © OpenStreetMap contributors.", linked to https://www.openstreetmap.org/copyright (`src/crm/components/farm/FindMyFarm.tsx:216`). Shown for our own Nominatim lookup (OpenStreetMap data) and for the gateway's OpenStreetMap land-use suggestion (`source: 'osm_landuse'`, marked in `src/crm/lib/gateway-parcel.ts:97`); not for a cadastral parcel.
    - **Gallipoli research data** (CC BY 4.0): "Data credit." with the citation stored on the farm (`custom_context.citation`, `scripts/demo/load-rf2-demo.mjs:42-46`), "Licence: CC BY 4.0" linked to the licence, "Changes made: AGEO QFE-201 selected rain-free, non-overlapping windows and worked out each port's rise and its timing. Shown here as an example; the creators do not endorse Report.Farm.", and "Vincenzo: ORCID 0000-0001-7486-4918" linked to orcid.org. Drawn only when the farm is the Gallipoli demo farm (`custom_context.rf2_demo = 'gallipoli'`, which exists only in demo accounts) and the screen is showing rows of origin `public_reference` (which only demo accounts are sent, `api/v1/farm/features/_rf2/shared.mjs:70-71`). Screens: `src/crm/features/data-quality-watch/index.tsx:62`, `farm-instruments/index.tsx:108`, `irrigation-receipt/index.tsx:78`, `response-iq/index.tsx:93`, `water-iq/index.tsx:69`, `electrical-iq/index.tsx:60`, `ground-iq/index.tsx:59`, `thermal-iq/index.tsx:59`, `sensor-disagreement/index.tsx:68`, `review-drafts/index.tsx:90`. The Gallipoli farm has no zones, so in practice the zone screens draw nothing for it; the credit is there if that changes.
    - The visits list in action cards (`src/crm/features/action-cards/Visits.tsx`, end of `VisitsPanel`) carries the same Gallipoli credit when a visit's origin is `public_reference`.
    - **Not done**: other greenness screens (alerts, persistence, fix check, action cards) still do not name the source, as before. The NASA POWER reference sentence and the shorter soil credit on the land panel (table above) were not in this decision.
21. **Terms checked (2026-12-28)**: the Esri, OpenStreetMap, Nominatim, Copernicus and Gallipoli (CC BY 4.0) credits were read against each provider's own terms and fixed where they fell short; the table, source links and owner decisions are in `docs/core/data-credits.md`. In short: the Esri line now reads "Powered by Esri | Source: Esri, Vantor, Earthstar Geographics, and the GIS User Community" and stays open on wide maps; Find my farm's address lookups now go to our own Nominatim through our API (the public server is used only in development, a second apart); the Copernicus and Gallipoli credits already met their terms. Decided since (2026-12-28, see that file): Esri tiles replaced by EOxCloudless 2016 (CC BY 4.0) with the credit on every imagery screen, inherited ones included; our own Nominatim. Still not quoted anywhere in this repo: terms for Element 84 Earth Search, the Amazon Web Services file hosts (Sentinel-2 and USGS elevation files), the MapLibre demo tiles and the OpenMapTiles fonts. FEMA (checked 2026-12-28, same file): the flood layer is a US government work on FEMA's own server, commercial use allowed; USA Structures' data is fine and its credit now matches the item, but its host is Esri's ArcGIS Online, whose site terms are an owner decision. Commercial use of the USDA soil survey is still marked unclear in `docs/features/water-map.md` and `docs/features/report-land.md`.
22. **Outside hosts checked 2026-12-29** (section "Outside hosts: CSP and code check"). To confirm:
    - that no customer role can open the staff-only screens (page yellow box);
    - Mapillary's terms before any key is set in production, and the unpkg.com textures' licence;
    - whether to drop `unpkg.com` from the CSP's `script-src` (nothing uses it there);
    - EOX's written answer on the tile cache and offline packs (draft email
      `docs/core/eox-offline-packs-email.md`) before the cache is switched on;
    - whether the page should keep naming staff-only services at all (a lawyer may prefer a
      separate staff notice).

## Not verified

- Nothing was run: no server, browser or database. Statements are from reading code only; live configuration (env vars) may switch parts on or off (assistant, Turnstile, Keycloak, AlphaGeo, backups, `ACCESS_GATE`).
- Which outside services each deployed environment actually points to (every base URL can be overridden by an env var).
- What Keycloak itself stores (login events, its own cookies, its SMTP sender for the password email).
- What Stripe, Resend, Cloudflare, Anthropic and the public services keep of what they receive (their own policies).
- That the staff-only screens (`dashboard.html`: OSM tiles, Terrain Tiles, unpkg.com, Mapillary) cannot be opened by a customer role. Taken from `map-tile-terms.md`, not tried in a browser.
- Mapillary's terms and what it keeps; whether a Mapillary key is set in any deployment.
- `210_farm_rls.sql` was not opened; RLS is cited from the reference to it and the per-feature policies read.
- Line numbers marked "around" were located by reading, not by exact grep.
- The terms pages of Element 84 Earth Search and Amazon Web Services (as host of the Sentinel-2, USGS elevation and Terrain Tiles files) were not read. Nominatim, OpenFreeMap, the OSM tile server, Terrain Tiles' attribution, OSRM and Overpass were read on 2026-12-28/29 (`data-credits.md`, `map-tile-terms.md`); Esri, the MapLibre demo server and OpenMapTiles are no longer used.
- EOX's Fair Use Policy and General Terms and Conditions were not read; a draft email asking EOX is in `docs/core/eox-offline-packs-email.md` (for the owner to send).
- What the image file hosts can tell from the parts of files we read is worked out from the code (byte ranges of a window), not measured.
- The credits check is from code only: no screen was opened, so how MapLibre's compact credit looks on each screen size was not seen. The credits added under item 20 were checked by type check and tests, not by opening the screens in a browser.

## To publish (files this task could not touch)

- `app/vite.config.js`: add `privacy: resolve(__dirname, 'privacy.html')` to the build inputs (around line 134) and `'privacy.html'` to `CESIUM_FREE_ENTRIES` (around line 53), or the page is not built.
- `app/api/server.mjs`: add `'/privacy.html'` to the gated page list (around line 897) while in preview, or to `PUBLIC_HTML` once published.
- Footers of the public pages link "Privacy" to `company.html#privacy`; point them to `./privacy.html`, and update the Trust section of `company.html:278-281`, which says the notice is not published. `contact.html:432` already links `/privacy.html`.
- Remove the banner, the `noindex` line and every yellow box before publishing.
