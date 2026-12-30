# Webhooks

Built 2026-12-18, review findings fixed the same day. **Not switched on**: the migration adds the catalogue entry `webhooks` with `built = true` and leaves its state as `planned`.

## What it does

An account owner registers up to five https addresses of their own systems. When an alert is raised, when an alert's status or severity changes, or when a report is made, we send each switched-on address a short JSON message signed with that address's own secret. The owner can send a test message, switch an address off and on, remove it, and read the newest 100 messages with what happened to each.

| Where | What |
|---|---|
| `app/api/v1/farm/features/webhooks/rules.mjs` | Every decision: which addresses are allowed, which network addresses are ever connected to, signing, keeping the secret, what a message says, waits and giving up. No network, no database. |
| `.../send.mjs` | The only code that connects to a typed address. |
| `.../deliver.mjs` | Events to messages, the worker, the test button. |
| `.../feature.mjs` | Routes, event handlers, worker and the "switched off" email. |
| `app/api/v1/db/sql/495_feat_webhooks.sql` | `farm.webhook_endpoint`, `farm.webhook_message`, the catalogue entry. |
| `app/api/v1/db/sql/496_feat_webhooks__more.sql` | `farm.webhook_try`: one row per try, the per-account count behind the per-minute cap. Not touched when an address is removed. |
| `app/src/crm/features/webhooks/` | The owner's page: `/operations.html?view=webhooks`. |

### Who may

Account owners only (`needs: 'owner'`). Managers and viewers get 403 on every route and do not see the page. Adding, changing, testing and removing need **both** the `account:owner` role **and** that the account is the person's own (`ownOwner` in `feature.mjs`). The platform's owner check also lets `platform:admin` through, so without the role check a staff user whose home account is a customer's account could have added an address there; that is refused and tested. Report.Farm staff can read the list and the log, but get `own_account_only` (403) on every change: where a customer's data goes is the customer's decision. The list says `can_change`, and the page shows the buttons only when it is true.

An address's path and query often hold the customer's own token (chat and automation services work that way). So only the owner's own page shows the whole address. Staff see `https://host/…`; the audit log keeps that short form and a SHA-256 hash of the address; the "switched off" email shows the short form. The page asks owners not to put a password or key in the address, since every message is signed.

### Routes

| Route | |
|---|---|
| `GET /farm/webhooks` | The addresses (never their secrets; staff see hosts only), the limits, `ready` (false when the server has no key to keep secrets with) and `can_change`. Keeps working while paused. |
| `POST /farm/webhooks` `{ url }` | Adds one. The answer holds the signing secret; it is never shown again. |
| `PUT /farm/webhooks/:id` `{ on }` | Switch off or on. Switching on starts the failure count again. |
| `DELETE /farm/webhooks/:id` | Removes it and its log. |
| `POST /farm/webhooks/:id/test` | Sends one test message now and says whether it arrived. Tried once; a failed test never counts towards switching the address off. A delivered test starts the count of given-up messages again, as any delivery does. |
| `GET /farm/webhooks/:id/messages` | The newest 100 messages. Keeps working while paused. |

## The message (for customers)

```
POST <your address>
Content-Type: application/json
User-Agent: ReportFarm-Webhooks/1
X-ReportFarm-Event: alert.created.v1
X-ReportFarm-Delivery: 6f1c…        (the message id; the same on every try)
X-ReportFarm-Timestamp: 1766066651  (seconds since 1970, the moment of this try)
X-ReportFarm-Signature: v1=5d41…    (hex)

{"id":"6f1c…","type":"alert.created.v1","created_at":"2026-12-18T14:04:11.000Z","data":{…}}
```

`data` by type:

- `alert.created.v1`, `alert.updated.v1`: `alert_id`, `farm_id`, `farm`, `zone_id`, `zone`, `category`, `severity`, `status`, `title`, `summary`, `raised_at`. A change also has `previous_status` and `close_reason`. Category, severity and status are as they were when the event happened, so a late message still says what happened then.
- `report.created.v1`: `report_id`, `farm_id` (null for an account-wide report), `farm`, `kind`, `made` (how the report was made, passed on as the platform records it: today `on-demand`, `scheduled` or `urgent`; more may be added, so treat it as open-ended), `title`, `period_start`, `period_end`.
- `webhook.test.v1`: a sentence saying it is a test.

Anything we do not have is `null`. Titles are cut to 200 characters and summaries to 500. People's names, close notes, the evidence behind an alert and the body of a report are never sent. To read the whole thing, the customer's system follows the id into Report.Farm.

### Checking the signature

1. Take the raw body exactly as received, before any JSON parsing.
2. Compute HMAC-SHA256 with the address's signing secret (the whole text, including `whsec_`) as the key, over `<X-ReportFarm-Timestamp>.<body>` (the timestamp, a full stop, the body). Write it in lower-case hex and put `v1=` in front.
3. Compare it with `X-ReportFarm-Signature` in constant time. Refuse if they differ.
4. Refuse if the timestamp is more than five minutes from your clock, so a copied message cannot be replayed later.
5. A message can arrive more than once and out of order. Use `X-ReportFarm-Delivery` to skip one you already have.

```js
const crypto = require('node:crypto');
function fromReportFarm(rawBody, headers, secret) {
  const timestamp = headers['x-reportfarm-timestamp'];
  const given = headers['x-reportfarm-signature'] || '';
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
  const want = 'v1=' + crypto.createHmac('sha256', secret).update(timestamp + '.' + rawBody).digest('hex');
  return given.length === want.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(want));
}
```

`verify()` in `rules.mjs` does exactly this, and the tests check our messages with it. The same text is on the owner's page.

## Delivery

- An event handler (`on`) writes one row per switched-on address into `farm.webhook_message`. A unique index makes an event handed over twice one message. Only addresses that are on, and only while the customer may use `webhooks` (on and in their plan), get new messages. Off, paused and addresses switched off get nothing new; there is no catching up on what happened while off.
- The worker (`deliver`, every minute, only where `SCAN_WORKER=1`) looks at up to 200 due messages a run, every customer's first before anyone's second. Each message is claimed on its own just before its try. At most eight tries are under way at once for all customers together, and at most **two for one customer**; customers take turns for the free places. A run starts no new try after 45 seconds; what was not started waits, untouched, for the next run. So a customer whose system never answers holds two places for 8 seconds at a time and cannot hold up anyone else (tested with two customers).
- Only a 2xx answer is a delivery. Anything else, a redirect, a timeout or no connection is a failed try. Failed tries wait 1 minute, 5 minutes, 30 minutes, 2 hours and 6 hours, then the sixth failure gives the message up (about 8.6 hours in all).
- After three messages in a row are given up with no delivery between, the address is switched off (`off_reason = 'failures'`) and the account owners are emailed once, through `queueEmail`. Switching it back on sends what is still waiting.
- A message still waiting after 48 hours is not sent (`expired`) and does not count against the address. The log keeps finished messages 30 days.
- A try cut off by a restart is put back after five minutes, so a message can be sent twice. Receivers are told to expect that.
- A message we cannot sign (the server's key is missing or was changed) is **our** fault, not the customer's. Nothing is sent, no try is used, it does not count against the address, and nobody is emailed. It waits (looked at again every 15 minutes) and expires after 48 hours like any other; the worker writes a warning to the server log for staff. The owner's log says "a problem on our side".
- While an address is switched off, its waiting messages are held. The page says so: each goes out only if the address is switched on within 48 hours of the message being made.

## Safety: the typed address

The address is typed by a user, so this is the most dangerous code in the product. Each rule has a test that shows the refusal.

- **Never one of our own names** (`isOurHost`): `report.farm` and every name under it, the hosts of `APP_ORIGIN` and `PUBLIC_BASE_URL`, and the names in `WEBHOOKS_DENY_HOSTS`, with every name under them (`our_own_address`). Otherwise an owner could make the product post to its own API or other services on its own public addresses. Checked when added and at every try.
- **When it is added and again at every try** (`checkUrl`): https only; no port other than 443; a name, never a number in any spelling (`127.1`, `2130706433`, `0x7f.1`, `[::1]` are all refused, because the URL parser turns them into addresses first); no user name or password; no `#`, spaces, backslashes or control characters; no single-word names such as `localhost`; at most 500 characters.
- **The name is looked up, and every answer must be public** (`isPublicAddress`, `checkAddresses`). One private answer among public ones is a refusal. Refused for IPv4: this network, private (10/8, 172.16/12, 192.168/16), carrier-grade NAT (100.64/10, also Alibaba's metadata address), loopback, link-local (169.254/16, where AWS, Azure and Google keep their metadata services), 192.0.0/24 (also Oracle's metadata address), documentation, benchmarking, 6to4 relay, multicast, reserved and broadcast. For IPv6 only global unicast (2000::/3) is allowed, less 2001::/23, the documentation ranges and 6to4; that refuses loopback, unique local (fc00::/7, where AWS and Google keep their IPv6 metadata services), link-local, multicast and every form that carries an IPv4 address inside (`::ffff:a.b.c.d`, `64:ff9b::/96`, 6to4, Teredo). The ranges are those of the IANA special-purpose address registries ([IPv4](https://www.iana.org/assignments/iana-ipv4-special-registry/), [IPv6](https://www.iana.org/assignments/iana-ipv6-special-registry/)); nothing is fetched from them at run time.
- **The connection goes to the address that was checked** (`send.mjs`). The connection is given a lookup that can only return the checked addresses, so a name that changes after the check cannot move it. TLS still checks the certificate against the name, TLS 1.2 or newer. A fresh connection every time.
- **No redirect is followed.** A 3xx is recorded as a failed try.
- **Short and small.** The lookup has 3 seconds, the try 8 seconds from connecting to the first line of the answer. A message is at most 16 KB (ours are usually under 2 KB; a test fills every field with four-byte characters and stays under 16 KB). Only the status of the answer is read; its body is dropped unread.
- **Caps.** Five addresses per account. At most 60 tries per account in any minute, test messages included; the test button answers 429 beyond that and the worker leaves the rest for the next run. The count is kept in `farm.webhook_try`, apart from the messages, so removing an address and adding it again does not reset it (tested). Counting and recording a try is one step under a lock per account, so test buttons pressed at the same moment, or a test beside the worker, cannot pass the cap together (tested with five at once).
- **Request bodies** to our routes are at most 4 KB. A larger one gets 400 `body_too_large` (read and dropped up to 64 KB; past that the connection is cut).

### The tests' stand-in receiver

Tests cannot use the network. With `NODE_ENV=development` only, `WEBHOOKS_TEST_RECEIVER=127.0.0.1:<port>` sends names ending in `.test` (a top-level name that never exists on the internet) to a stand-in on this machine over plain http. Outside development the setting does nothing: the name is looked up like any other and, if it pointed at this machine, refused. The setting accepts only `127.0.0.1` and a port from 1024 up. The unit tests show it is ignored for `production`, `staging`, `test`, an empty value and misspellings of `development`. `NODE_ENV=development` is the same line the platform draws for dev sign-in and for skipping the sign-in configuration check (`api/server.mjs`), so a server that is not in development cannot start without real sign-in either.

## Secrets

Each address gets its own random secret (`whsec_` and 32 random bytes). We need it in the clear to sign, so it cannot be stored as a hash. It is stored encrypted with AES-256-GCM under a key that is not in the database (`WEBHOOKS_SECRET_KEY`), and shown to the owner once, when the address is added. The list shows its last four characters so secrets can be told apart. A lost secret: remove the address and add it again.

Changing `WEBHOOKS_SECRET_KEY` makes every stored secret unreadable. Messages then wait without being tried (see Delivery), expire after 48 hours, and never switch an address off or email the customer. Putting the old key back sends what is still waiting. There is no key rotation: an owner whose secret can no longer be read has to remove the address and add it again.

## Settings

| Variable | |
|---|---|
| `WEBHOOKS_SECRET_KEY` | Required outside development: at least 32 characters, kept out of the database. Without it nothing can be added (the page says so) and nothing can be signed. In development a fixed development key is used when it is missing. |
| `WEBHOOKS_TEST_RECEIVER` | Tests only, `127.0.0.1:<port>`. Ignored unless `NODE_ENV=development`. |
| `APP_ORIGIN` / `PUBLIC_BASE_URL` | The link in the "switched off" email. Their hosts are also refused as webhook addresses. |
| `WEBHOOKS_DENY_HOSTS` | Optional, comma-separated names that may never be an address (with every name under them), such as our other public services. `report.farm` is always refused. |
| `SCAN_WORKER=1` | Runs the delivery worker, like the other workers. |

## Numbers and where they came from

All of these are our own starting points, chosen here, not measured. They are in `LIMITS` and `WAITS` in `rules.mjs`.

| | Value | Why |
|---|---|---|
| Addresses per account | 5 | Enough for a few systems; small enough to bound the work one account causes. |
| Tries per account per minute | 60 | One a second on average; well above what alerts and reports produce. |
| Waits between tries | 1 min, 5 min, 30 min, 2 h, 6 h | Growing, so a system that is down for a few hours still gets its messages. |
| Messages given up before an address is switched off | 3 in a row | So one bad message does not switch an address off, and a dead address stops within about a day. |
| Try deadline | 8 s, lookup 3 s | Long enough for a slow receiver, short enough that one cannot hold the worker. |
| Tries at once | 8 in all, 2 per customer | So a receiver that never answers holds two places, not the worker. |
| A run starts no new try after | 45 s | So a run ends before the next minute's. |
| A message we cannot sign is looked at again after | 15 min | |
| Message size | 16 KB | Every field is cut to a set length, so ours cannot reach it (tested). |
| Expiry, log kept | 48 h, 30 days | |
| Signature tolerance told to customers | 5 minutes | |

## Outside sources

None. No outside service is asked anything. The only outside connections are to the addresses customers type, carrying the customer's own data to the customer's own system.

## Left out, and why

- **Choosing which events an address gets, more event types, or a filter by farm.** Not asked for; every address gets all three.
- **Secret rotation with two secrets at once.** Remove and re-add gives a new secret, with a gap.
- **Resending a given-up message by hand.** Not asked for.
- **Message bodies in the log.** The log says what was sent, when and what happened, not the body.
- **Catching up after an address was off.** Events while off are not queued for it.
- **Ordering.** Each event type is handed over on its own, so an alert change can arrive before the alert's creation message when both happen within seconds. Customers are told.
- **Proxy for outgoing connections.** If the server must send through a proxy, the pinned-address connection in `send.mjs` needs changing.
- **Refusing our own server's public IP addresses** when they are reached under another name. Names are refused (above); an address whose lookup gives our server's own IP under a stranger's name is not, because the app does not know its public IPs. A list of them could be added like `WEBHOOKS_DENY_HOSTS`.
- **Keeping the address's path and query encrypted at rest.** They are hidden from staff, the audit log and email, but stored in the clear in `farm.webhook_endpoint` so they can be sent to.

## Not verified

- No message has been sent to a real address on the internet: the tests use stand-ins on this machine (plain http through the test setting, and an https stand-in with its own certificate to prove the connection is pinned and the certificate is checked by name). A real public name, IPv6, and the system's certificate store have not been tried.
- The worker has only run inside the tests, not on a server with `SCAN_WORKER=1`.
- The page has been type-checked, not opened in a browser.
- The "switched off" email was rendered in a test but not delivered.
- A name lookup that hangs is abandoned after 3 seconds, but the operating system's lookup cannot be cancelled and keeps one of Node's few lookup threads busy until it ends. Many such names added or tested at once could slow other lookups in the server. Reasoned from how Node works; not reproduced.
- A request body over 4 KB now gets 400; over 64 KB the connection is still cut without an answer. The platform's own `readBody` does that for every route; that is for the platform to change.
