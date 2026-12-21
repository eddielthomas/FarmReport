# Privacy notice: draft, evidence and open decisions

The draft page is `app/privacy.html`. It carries a sticky banner "Draft for review: not yet
published. Not legal advice." and `robots: noindex,nofollow`. It is **not** live: see
"To publish" at the end. Written 2026-12-21 from a read of the code on branch
`farm/security-and-crop-health`; nothing was run.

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
| Greenness readings from Sentinel-2 | `services/crop-reader/crop_reader.py:46-56` (Sentinel-2 L2A search), `:120-121` (NDVI values) |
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
| Record of actions with email, when, IP, browser; each email sent to an account member (address, subject) | `api/v1/email/notify.mjs:37-51` (`INSERT INTO iam.audit_event ... 'to', recipient, 'subject', subject`; with no account, `console.log` of `to=` instead); `api/v1/audit.mjs:6`, `:67-100` (`actor_email, ip, user_agent`); calls e.g. `auth-signup.mjs:155` (`auth.signup`), `farm/report-share.mjs:41`, `farm/features/data-export/feature.mjs:19`, `billing/trial-card.mjs:102`, `iam/close-account.mjs:59` |

### Cookies and browser storage

| Page says | Evidence |
|---|---|
| `rf.session` / `__Host-rf.session`, random, unreadable by scripts, only its hash stored, 1 day idle, 7 days max | `api/v1/middleware/session.mjs:14-15` (`MAX_AGE` 7 days, `IDLE` 1 day), `:20` (name), `:22` (hash), `:34-36` (`HttpOnly; SameSite=Lax; Secure`), `:44-51` |
| `rf.signin`, only during sign-in, 15 minutes | `api/v1/auth-oidc.mjs:25-26`, `:50` (`maxAge: 900`) |
| `rwr.access_pass`, only in passcode preview, 1 hour | `api/v1/middleware/accessGate.mjs:35`, `:40` (3600 s), `:105-108` (off unless `ACCESS_GATE=1`), `:119-131` |
| Browser storage: name, email, role; account chosen; theme; help tours; studio assets, notes, outlines and running scans (browser only, cleared on sign-out, not in the export) | `src/crm/lib/auth-store.ts:10-17`, `:31` (`clearStudioStorage` on sign-out), `:36` (`rwr.auth`); `src/crm/lib/tenant-store.ts:34`; `src/crm/lib/surface-store.ts:36`; `src/crm/components/ui/coachmark.tsx:47`; `src/crm/lib/scan-jobs.ts:40-66` (boundary ring, signals); `src/crm/lib/twins-store.ts:1-12` ("kept only in this browser... removed on sign-out"), `:246-262`; the data export reads only server tables (`farm/features/data-export/feature.mjs:1-12`) |
| No analytics or advertising scripts | grep of `*.html`, `src/`, `marketing/`, `public/` for Google Analytics, Tag Manager, gtag, Plausible, PostHog, Hotjar, Clarity, Segment: no hits. `marketing/site.js` sets no cookie or storage. CSP `api/v1/lib/hardening.mjs:113-119` lists no analytics host |

### Who receives data

| Page says | Evidence |
|---|---|
| Stripe: email, account short name and id, plan, acres or supplier farms | `api/v1/billing/stripe.mjs:65-71` (`email`, `name: req.tenant.slug`, `metadata: { tenant_id, tenant_slug }`), `:124` (`line_items: [{ price, quantity }]`), `:127` (`metadata: { tenant_id, plan_key, price_id, quantity }`), `:310` (subscription update with `want.quantity`); `api/v1/billing/pricing.mjs:10-12` (per_acre: quantity = acres; per_supplier_farm: quantity = farms); `subscriptions.mjs:175`, `:255` |
| Keycloak: name and email; emails a password link | `api/v1/iam/keycloak.mjs:104-109` (`username, email, firstName, lastName`), `:118-121` (`execute-actions-email`, `UPDATE_PASSWORD`) |
| Resend: address and contents of each email | `api/v1/email/send.mjs:1-30` (Resend SDK); kinds in `api/v1/email/notify.mjs:137-188` and `api/v1/email/templates.mjs` |
| Cloudflare: browser loads the check; we send the token, and the contact form's IP | `contact.html:682`, `src/crm/pages/Signup.tsx:48`; `api/v1/contact.mjs:205-221` (`remoteip`); `api/v1/auth-signup.mjs:72-82` (token only) |
| Anthropic: question, date, time zone, lookups; not names, emails, ids, notes, farm name | `api/v1/farm/features/assistant/rules.mjs:4-8`, `:19-20` (api.anthropic.com), `:41-47`; `assistant/claude.mjs:41-43` (`firstMessage(question, today, zone)`); `assistant/tools.mjs:1-10` ("Nothing here reads people... The farm's own name is never sent"), `:26-76` (the five lookups) |
| AlphaGeo: farm and zone outlines or boxes, name of the farm or asset scanned, account id, typed address or dropped pin; keeps outlines and names | `api/v1/farm/gateway.mjs:1-24` (relay; "the customer id the gateway sees is the session's"), `:58-60`, `:202-208` (pin as `{point:{lat,lon}}`), `:223-229` (typed address as `{address: q}` to `/api/gis/parcel`), `:253-255` ("the gateway stores the polygon in app_meta.aoi"); `api/v1/farm/gateway/rules.mjs:66-68` (`tenant_id` on scan body); `src/crm/lib/gateway-signals.ts:133` (`{ name, geom_geojson }`); `src/crm/lib/scan-jobs.ts:278` (`aoiFromGeom(geom, args.label)`); `src/crm/pages/farm/studio/StudioMap.tsx:661` (`label = selTwin?.name ?? property?.name`); `api/v1/farm/meridian.mjs:1-12` (`aoi: point|bbox|geojson`) |
| Element 84 Earth Search: zone outline; images read from AWS | `services/crop-reader/crop_reader.py:46`, `:54-56` (`"intersects": geometry`), `:88`, `:103-112` (asset `href`s) |
| USDA Soil Data Access: outline | `api/v1/farm/land/sources.mjs:5-6`, `:11`, `:28-30`; `api/v1/farm/features/water-map/sources.mjs:9-10`, `:22`, `:75` |
| USDA NASS Cropland Data Layer: outline | `api/v1/farm/land/sources.mjs:12`, `:85-89` (`computeHistograms` with polygon rings) |
| USGS elevation on S3: tile and part read, not the outline | `services/land-reader/land_reader.py:38-39` (S3 tile URL), `:46-50` (tile names); `api/v1/farm/land/sources.mjs:5-6` |
| FEMA flood, USGS hydrography: box rounded out to about 100 m | `api/v1/farm/features/water-map/sources.mjs:9-10`, `:20-21`, `:39`, `:54` (`toFixed(3)`) |
| FEMA USA Structures on Esri; USGS ponds; NOAA counties: box about 100 m | `api/v1/farm/features/structures/sources.mjs:4-12`, `:22-25`, `:61` |
| NOAA counties (regional) and Climate Prediction Center: about 1 km; Drought Monitor: county codes | `api/v1/farm/features/regional-outlook/sources.mjs:4-9`, `:19-20`, `:37`, `:51-54`, `:70` (`toFixed(2)`) |
| NWS forecast: point about 1 km | `api/v1/farm/weather/nws.mjs:1-12`, `:24` |
| NASA POWER: point about 1 km | `api/v1/farm/features/season-weather/power.mjs:61-67` |
| For most requests we identify as ReportFarm; no name, email, farm name or account id | User-agent `ReportFarm` in the Node sources (e.g. `land/sources.mjs:14`); the Python readers send library defaults, no ReportFarm agent (`services/crop-reader/crop_reader.py:60` `requests.post(SEARCH, json=body)` with no headers, `:88`, `:104` `rasterio.open`; `services/land-reader/land_reader.py:63`); "No customer details are sent anywhere" `land/sources.mjs:5-6`; "Never a name, an id..." `water-map/sources.mjs:9-11`, `structures/sources.mjs:11-12`, `regional-outlook/sources.mjs:8-9` |
| Browser: Esri tiles on farm maps | `src/crm/components/farm/FarmMap.tsx:31`, `FindMyFarm.tsx:50`, `BoundaryEditorMap.tsx:40`, `src/crm/pages/farm/studio/StudioMap.tsx:52` |
| Browser: MapLibre and OpenMapTiles fonts | `src/crm/components/farm/FarmMap.tsx:27`, `src/crm/pages/farm/studio/StudioMap.tsx:51` |
| Browser: Nominatim gets the typed address or pin and the visitor IP whenever our parcel lookup finds no outline or does not answer | `src/crm/lib/gateway-parcel.ts:84-89` (`normalizeParcel` returns null on nocoverage or no polygon), `:143`, `:150` (direct browser fetch to Nominatim), `:166-175`, `:190-197` (any gateway error or null parcel falls through to OSM); `api/v1/farm/gateway.mjs:67-68` ("No cadastral table is loaded yet"). So in most lookups the address goes to both AlphaGeo and OSM |
| Browser: Google Fonts on our pages, including the app, sign-in and shared reports | `contact.html:35-37`, `company.html:34-36`, `operations.html:11-14`, `studio.html:11-14`, `report.html:15-18`, `login.html:8-11`, `signup.html:8-11`, `register.html:8-11` (and this page; other HTML files in `app/` also load it) |
| Staff can open your account | `api/v1/farm/features/data-export/handlers.mjs:36-37` |

### What we do not do

| Page says | Evidence |
|---|---|
| We do not sell your data | No code found that passes customer data to anyone for money. The only paid-for surface is the partner shelf: `api/v1/db/sql/450_feat_partner-shelf.sql:1-18` (no customer data in its tables), `:21` (`paid` flag), `:48` (wording); `api/v1/farm/features/partner-shelf/handlers.mjs:79-87` (counts per offer per day, no user column). Outbound data only goes where listed above. **This is a code statement, not a legal one: see decision 7.** |
| Paid placements labelled, companies told nothing, opens counted per day | same as above |
| We do not keep your card | `billing/trial-card.mjs:148-157` (detach), `trial-card-rules.mjs:1-7`; payment checkout is Stripe-hosted (`billing/stripe.mjs:86-95`) |

### Retention

| Page says | Evidence |
|---|---|
| Closed: 30 days, then erased (farms, readings, alerts, reports, uploads, unused sign-ins) | `api/v1/iam/close-account.mjs:1-12`, `:28` (`GRACE_DAYS = 30`), `:126-176` (`eraseAccountData`: every table with `tenant_id`), `:180-217` (`eraseClosed`, Keycloak users), `:220-224` (uploads) |
| Not erased: outlines and names at AlphaGeo, the Stripe customer record | `close-account.mjs:126-224` has no gateway/AOI delete and no `stripe.customers.del`; `:94-97` only cancels subscriptions; `farm/gateway.mjs:255` (gateway stores polygons in `app_meta.aoi`) |
| Backups deleted within a further 35 days (default only); last copy kept if backups stop | `scripts/ops/backup-rules.mjs:10-12` (`DEFAULT_KEEP_DAYS = 35`, "not an owner decision"), `:72-80` (`BACKUP_KEEP_DAYS` accepts 1..3650); `docs/core/backups.md:119`, `:190-229`; same words in `src/crm/components/farm/CloseAccount.tsx:28-29`, `src/crm/pages/Login.tsx:35`, `api/v1/email/templates.mjs:313` |
| Lapsed plans closed 30 days after they end | `api/v1/iam/close-account.mjs:14-15`, `:101-123`; `api/v1/db/sql/620_account_lifecycle.sql:141` |
| Record of actions never deleted; account name becomes "Erased account" | `api/v1/db/sql/112_audit_immutable.sql:2-5`, `:25-34`; `api/v1/iam/close-account.mjs:9-12`, `:167-173` |
| Trial land: used 12 months; not deleted | `350_trial_land_and_signup.sql:3-5`, `:20-21`, the claim check reads only the last 12 months (around `:56-60`); no `DELETE FROM platform.trial_land` anywhere; excluded from erasure `iam/close-account.mjs:127-136` |
| Card fingerprint: 12 months then deleted daily | `610_trial_card.sql:22-34`; `api/v1/index.mjs:69` (daily job) |
| Sign-in records deleted 30 days after the session ends | `api/v1/middleware/session.mjs:106-108` (`expires_at` or `revoked_at` older than 30 days); `api/server.mjs:1143` (daily) |
| Sign-up records erased with the account they created; others not dated | `api/v1/iam/close-account.mjs:203` (`DELETE FROM platform.signup WHERE tenant_id = $1`); refused and repeat rows have no `tenant_id` |
| Contact form and newsletter: no deletion date | `api/v1/db/sql/103_contact.sql:4-6` (no tenant_id, so not erased); no delete of `public.contact_submission` or `public.newsletter_subscriber` found |

### Rights and protection

| Page says | Evidence |
|---|---|
| Owners download GeoJSON and CSV, singly or zipped | `api/v1/farm/features/data-export/feature.mjs:1-12`, `:40-41` (`needs: 'owner'`) |
| Owners close by typing the name; signed out at once; plan stops, no refund | `api/v1/iam/close-account.mjs:4-7`, `:32-41`, `:71-73`; `src/crm/components/farm/CloseAccount.tsx:26-30` |
| Stop a link, remove a webhook, change schedule recipients | `farm/report-share.mjs:6`; `farm/features/webhooks/` (delete route); `farm/report-schedule.mjs:4-6` |
| Row-level security per customer | `api/v1/db/sql/210_farm_rls.sql` (referenced from `200_farm_schema.sql:12`); e.g. `445_feat_assistant.sql:33-38`, `310_billing_stripe.sql:86-97` |
| Only hashes of session and report-link codes | `middleware/session.mjs:22`, `:46-48`; `farm/report-share.mjs:9` |
| Not SOC 2 audited | `company.html:160`, `:292` (existing public wording) |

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
| FEMA USA Structures on Esri (`services2.arcgis.com`) | Buildings | server | Box, 3 decimals |
| USGS 3D Hydrography (`hydro.nationalmap.gov`) | Streams, ponds | server | Box, 3 decimals |
| NOAA map services (`mapservices.weather.noaa.gov`) | County borders; CPC outlook | server | Box 2 or 3 decimals; point 2 decimals |
| NWS (`api.weather.gov`) | Forecast | server | Point 2 decimals; user agent includes `NWS_CONTACT` (our contact) |
| U.S. Drought Monitor (`usdmdataservices.unl.edu`) | Drought | server | County FIPS codes |
| NASA POWER (`power.larc.nasa.gov`) | Weather history | server | Point 2 decimals |
| Esri World Imagery (`server.arcgisonline.com`) | Base map on farm maps | browser | Visitor IP, tile coordinates viewed |
| MapLibre demo tiles / OpenMapTiles fonts | Map label glyphs | browser | Visitor IP |
| OSM Nominatim | Find-my-farm fallback, used whenever the gateway finds no outline or fails (common: no cadastral table loaded) | browser (`gateway-parcel.ts:140-155`, `:166-197`) | Typed address or pin lat/lon, visitor IP |
| Google Fonts | Fonts on public pages, app pages, sign-in pages, shared report pages | browser | Visitor IP, page referrer (including anyone opening a report link) |
| ASTERRA Recover API | Inherited RWR leak ingest; dormant until `ASTERRA_*` set | server (`api/asterra-client.mjs`, `api/ingest-asterra.mjs`) | Our ASTERRA login only; pulls data in, sends no customer data. Not on the page |
| Customer-chosen webhook URLs | Webhooks feature | server (`farm/features/webhooks/send.mjs`) | Alert/report messages (see `rules.mjs:247-266`) |
| Upload object store (`MINIO_ENDPOINT`) | Uploaded files | server (`api/v1/lib/minio.mjs`; erased by `iam/close-account.mjs:220-224`) | Every file a customer uploads. **Provider and country unknown: owner decision (see 4).** |
| Off-box backup store (`BACKUP_S3_*`) | Backups | ops script | Encrypted dumps of all data and Keycloak hashes (`docs/core/backups.md`). **Not on the page: provider not chosen.** |

Also in the CSP and inherited (RWR) screens, not reached from the farm pages I read:
CARTO basemaps, OpenFreeMap, OpenStreetMap tiles, Mapillary, Overpass, OSRM, and unpkg.com
(globe textures in `dashboard.html:1748-1751` and `src/engines/globe-three.js:18`; in CSP
`script-src` and `img-src`, `hardening.mjs:113`, `:116`)
(`api/v1/lib/hardening.mjs:116-119`, `src/engines/*`, `src/crm/pages/field/*`,
`src/crm/pages/CustomerConsole.tsx`). Left off the page; confirm whether customers can reach
those screens.

## Decisions for the owner or a lawyer

1. **Legal entity** name and address (page placeholder).
2. **Privacy contact email** (page placeholder, used twice). Existing public addresses are `ops@report.farm` and others in `contact.html:50-80`; none is named for privacy.
3. **Jurisdiction and governing law**; which laws the notice is written for (GDPR / UK GDPR, CCPA/CPRA and other US state laws). Rights wording, legal bases (GDPR), "sale/share" definitions (CCPA), and how to complain to a regulator are left as a placeholder.
4. **International transfers.** Stripe, Resend, Cloudflare, Anthropic, Esri, Google and AWS are outside any one country; where the app, database, Keycloak, AlphaGeo and backups are hosted is not in the code. Needed for GDPR wording.
5. **Children.** No age check exists in sign-up or contact. Decide a minimum age and say it.
6. **AlphaGeo and Stripe after closing**: confirm AlphaGeo is run by the same business, where it is hosted, and what it keeps (it stores AOI polygons and names in `app_meta.aoi`, and receives typed addresses and pins). Closing an account does not delete the AOIs at AlphaGeo or the Stripe customer record (email, billing address, name, tax id, invoices); only subscriptions are cancelled. Either build a gateway AOI delete and a Stripe customer delete in `close-account.mjs`, or keep the page's sentence saying they are not deleted.
7. **"We do not sell your data"**: true of the code read (no data passed for money; partner offers are paid placements that receive nothing about customers). A lawyer should confirm the sentence under CCPA's broad "sell/share" definitions, given the paid partner shelf, Google Fonts and Esri tile requests.
8. **Retention gaps** (page shows yellow boxes):
   - `platform.trial_land` rows are never deleted, only ignored after 12 months; they also survive account erasure by design. Decide a deletion date (a prune like `trial_card_prune`).
   - `platform.signup` rows with no account (refused, already-exists) are never deleted.
   - `public.contact_submission` (with plain IP) and `public.newsletter_subscriber` are never deleted.
   - `iam.audit_event` keeps email, IP and user agent forever, even after erasure (append-only by design). Decide whether to say "kept for N years" and add a lawful way to age it out, or keep it and justify it.
   - Backups: 35 days is only the default; `BACKUP_KEEP_DAYS` can be 1 to 3650 (`backup-rules.mjs:10-12`, `:73-80`). Confirm the production value (page box).
   - Backups: the newest dump is never pruned if backups stop (`docs/core/backups.md:205-209`). The page says so; drop that sentence if the owner prefers the shorter wording already used in the app.
9. **Newsletter unsubscribe.** The confirmation page promises "Unsubscribe any time from the footer of our emails" (`api/v1/contact.mjs:474`), but no unsubscribe route or newsletter sender exists in the code. The page says "write to [privacy contact email]" instead. Build the route or change that sentence.
10. **Signup IP hash strength.** The sign-up IP is an unsalted SHA-256 of `signup:<ip>` (`auth-signup.mjs:67-68`). Any IPv4 address can be recovered by trying all of them. The page calls it "a scrambled form (a hash)", which is accurate but may suggest more protection than it gives. Consider an HMAC with a secret, like the card hash. Also: for sign-ups that create an account, the plain IP is written anyway to the record of actions (`auth-signup.mjs:154` `recordAudit` with `req.tenant` set; `audit.mjs:70`, `:86-99`), which is never deleted, so the hash protects nothing for those.
11. **Contact form IP in email.** The visitor IP and browser go into the staff notice email through Resend (`templates.mjs:72-73`). Keep, or drop from the email.
12. **Cookies set by Keycloak, Stripe and Cloudflare**: not visible in this code; list them after checking the live pages, and decide whether a cookie banner is needed where you sell (only strictly necessary cookies were found in our own code).
13. **Effective date** and how changes are announced.
14. **Inherited RWR modules** (field technician location tracking `api/v1/field/location.mjs`, field uploads with GPS `api/v1/field/uploads.mjs`, chat, sales leads/contacts) still exist and collect personal data, but are refused to Report.Farm roles (`docs/core/inherited-routes.md`). They are not on the page. Remove them, or describe them.
15. **Buyers' supplier data**: buyers enter third parties' contact details and farm outlines. Decide who is controller/processor for that data and say it (lawyer).
16. **Staff access**: the page says staff can open an account to help. Decide whether to say when, and whether that is logged.
17. **Server logs**: where they are kept and for how long. Emails sent with no account (contact form, newsletter confirmation, register/reset) print the recipient address to the server log (`email/notify.mjs:38-40`); the page does not mention logs yet.
18. **Upload store**: provider and country of `MINIO_ENDPOINT` (needed with decision 4).

## Not verified

- Nothing was run: no server, browser or database. Statements are from reading code only; live configuration (env vars) may switch parts on or off (assistant, Turnstile, Keycloak, AlphaGeo, backups, `ACCESS_GATE`).
- Which outside services each deployed environment actually points to (every base URL can be overridden by an env var).
- What Keycloak itself stores (login events, its own cookies, its SMTP sender for the password email).
- What Stripe, Resend, Cloudflare, Anthropic, Esri and the public services keep of what they receive (their own policies).
- That the inherited screens using CARTO, OpenFreeMap, OSM tiles, Mapillary, OSRM are unreachable by customers.
- `210_farm_rls.sql` was not opened; RLS is cited from the reference to it and the per-feature policies read.
- Line numbers marked "around" were located by reading, not by exact grep.

## To publish (files this task could not touch)

- `app/vite.config.js`: add `privacy: resolve(__dirname, 'privacy.html')` to the build inputs (around line 134) and `'privacy.html'` to `CESIUM_FREE_ENTRIES` (around line 53), or the page is not built.
- `app/api/server.mjs`: add `'/privacy.html'` to the gated page list (around line 897) while in preview, or to `PUBLIC_HTML` once published.
- Footers of the public pages link "Privacy" to `company.html#privacy`; point them to `./privacy.html`, and update the Trust section of `company.html:278-281`, which says the notice is not published. `contact.html:432` already links `/privacy.html`.
- Remove the banner, the `noindex` line and every yellow box before publishing.
