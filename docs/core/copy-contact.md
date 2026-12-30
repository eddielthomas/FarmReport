# Contact form, emails and the files machines read

Change "copy-contact", 2026-12-20. Packages P5 and P6 (R3.1, R3.2, R3.4, M2.15, S1.10).

## The contact form (`app/contact.html`, `app/api/v1/contact.mjs`)

**Farm codes.** The two required choices are stored as farm codes:

| Field | Codes |
|---|---|
| `industry` (operation type) | `row_crops`, `orchard_vineyard`, `livestock_mixed`, `buyer`, `ag_insurance`, `ag_lending`, `other` |
| `mission_line` (what to monitor) | `crop_health`, `field_change`, `yield_risk`, `farm_map`, `integration`, `reports` |

The form used to send another product's codes (a row-crop farm arrived as `water`). Those
are still accepted and stored as the farm code they stood for on the form: `water` →
`row_crops`, `oil_gas` → `orchard_vineyard`, `power` → `livestock_mixed`, `defense` → `buyer`,
`insurance` → `ag_insurance`, `asset_finance` → `ag_lending`; `leak_loss` → `crop_health`,
`asset_recovery` → `field_change`, `infra_risk` → `yield_risk`, `physical_ai` → `farm_map`,
`ops` → `reports`. Rows saved before this change keep their old codes in the
database. `choiceLabel()` in `contact.mjs` turns any code, old or new, into a farm label,
but **nothing that reads stored rows calls it yet**: the admin list
(`contact_admin.mjs`) still shows the raw codes, so old rows still read `leak_loss` or
`water` there, and promoting a request copies the raw code into `sales.lead.interest`.
That file belongs to the platform; the change is asked for in the report. The labels live in `OPERATION_TYPES` and
`INTERESTS` in `contact.mjs`: change a word there. No migration: the columns have no
check on these values.

The timeline choice sent `30d`, `1_3m`, `3_6m`, which the server and the database refuse,
so choosing a timeline made the form fail. The page now sends `within_30`, `1_3_mo`,
`3_6_mo`. The page also now shows the server's error on the right field (it expected an
`errors` list the server never sends).

**Captcha.** `captchaPlan(env)`: with `TURNSTILE_SECRET_KEY` the token is checked; without
it the check is skipped only when `NODE_ENV=development`. Anywhere else the form answers
503 `captcha_unavailable` and saves nothing. Tokens over 2048 characters are refused
without asking Cloudflare (their documented maximum), and the check times out after 10
seconds. `TURNSTILE_VERIFY_URL` lets tests use a stand-in. Only a JSON `success: true`
passes: a string `"false"`, an error page or a 500 all fail.

**Order of checks.** Fields first (each must be text or absent: a list, an object or a
number gets 400 `<field>_invalid`; control characters are taken out of every field, and
out of the message except tabs and line breaks), then the missing-secret 503, then the
hourly limit (5 an hour per address), then Cloudflare. The limit is counted before
Cloudflare is asked, so failed captchas count and nobody can make the server call
siteverify without limit.

**Address.** `x-forwarded-for` is read only when `TRUST_PROXY=1` (the rule
`middleware/session.mjs` already uses) and only if it is a real address; otherwise the
socket address. Before, anyone could send a new address each time and get round the limit.
Behind a proxy, `TRUST_PROXY=1` must be set, or every visitor shares the proxy's address
and its 5 an hour.

**Bot trap.** A request that fills the hidden `website` field still answers 200 and is
filed as spam, but it now shares the hourly limit: past it, nothing is saved.

**Emails.** The visitor's confirmation and the internal notice carry the labels ("Crop
health", "Row crops"), never a code. One reply time everywhere: **5 business days**
(`CONTACT_REPLY_TIME` in `templates.mjs`; the page says it in words in several places).
The "24/7 farm ops line" and "specialist" routing are gone. The visitor's confirmation no
longer repeats their message (it goes to an address nobody has checked, so it must not
carry someone's text to a stranger); it repeats only their first name, on one line. The
internal subject is kept on one line too.

**Page wording removed or softened.** One business day → 5 business days; "NDA-ready by
default" → "NDA on request"; on-call; the SOC 2 / GDPR / CCPA note; water anomalies, water
loss, seepage, land movement, flood and yield-shortfall early warning; "a real person reads
every request"; pricing tiers; the radar (Sentinel-1) and Landsat figures, which we do not
use. Footer links no longer point at `#leak-detection`-style anchors.

After review, the page adds no claim of its own: the audience tiles keep only their one
softened sentence (the feature bullets are gone); the heading, button and success message
say "Ask about your farms", "Send request" and "Request received", not "farm plan"; the
figures section is "Farming, by the numbers" with four published figures (the pests and
diseases figure and the hunger figure are gone, as is the "finding out too late"
framing); the Sentinel-2 tile says only that the images are open data; the footer line
is "Farm intelligence for growers and for the buyers who source from them."

## Welcome email

Describes adding a farm, drawing or importing outlines (GeoJSON, KML, zipped Shapefile,
which is what `BoundaryImport.tsx` accepts), zones, and that what shows depends on the plan
and what is switched on. The RWR screens (left panel, right rail, AI summary, coach marks,
GeoTIFF upload) are gone. It makes no claim about crop health or how long readings take
(that panel was removed after review, since crop health is not switched on for every
account). Nothing calls `notifyWelcome` today.

## Register and access pages

`register.html` says Report.Farm, not AlphaGeo, and no longer shows the old `AG-` code
format. `access.html` lost the SOC 2, "24/7 mission desk" and "issued under NDA" badges.
Its `?next=` goes through `safeNext()`: the value must start with `/` and hold no space,
control character or backslash (browsers drop tabs and line breaks, so `/%09/evil.example`
would have become `//evil.example`), and it is kept only if it resolves to this site. The
full same-site address is used, so `/.//evil.example` cannot become `//evil.example`.
Anything else goes to `./login.html`. The unit test reads the function out of the page.

## Files machines read (`app/public/`)

- `llms.txt`, `llms-full.txt`: rewritten from the catalogue (`341` seed and the later
  `built = true` migrations). Only built parts, each with its limits; says plainly that
  none is switched on for customers yet. No prices, plans, accuracy figures, unbuilt scans
  (radar, thermal, sharp imagery, yield) or compliance claims. The gateway scan is left
  out: it is built but its gateway is not reachable. The assistant entry says the data sent
  to Anthropic includes zone names, as the catalogue does.
- `sitemap.xml`: the six public pages, no `#fragments` (search engines ignore them, and
  the anchors are being renamed elsewhere).
- `sitemap-images.xml`: only `/brand/og-home.png`, the one social image that exists.
- `og/*.svg`: Report.Farm wording, no RWR Sentinel branding. No PNGs were made (that needs
  `sharp`, which is not installed).

## For the owner to decide

- **Privacy policy.** The form makes visitors agree to `/privacy.html`, which does not
  exist. It was not written here. It must also say that field outlines go to USDA and that
  questions go to Anthropic.
- **Reply time.** 5 business days was chosen as the cautious promise.
- **Mailboxes.** ops@, onboarding@, partners@ and press@ are still on the page and in
  `llms.txt`. Make sure each one is read, or remove it.
- **NDA.** The form still offers "An NDA is required before our first call".
- **Turnstile site key.** The page carries a placeholder site key
  (`0x0000…`). With a real `TURNSTILE_SECRET_KEY` and that placeholder, every visitor
  fails the check. Put the real site key in `contact.html` before launch.

## Tests

- `node --test tests/unit/copy-contact.test.mjs` (23 tests): codes, labels, the captcha
  rule, the 503 outside development, non-text fields, the address rule, the emails (labels,
  one-line subject, no echoed message, no welcome claims), the `?next=` rule, and checks on
  the page and public files.
- `node scripts/dev/test.mjs tests/integration/copy-contact.test.mjs` (11 tests): through
  the API with a stand-in siteverify that can also answer 500, HTML or a non-boolean
  `success`; non-text fields; a line break in a name; the limit counted before
  Cloudflare; `x-forwarded-for` ignored without `TRUST_PROXY`; the bot trap's limit.
