# Gateway relay (`/api/v1/farm/gw/*`)

The relay passes a signed-in customer's map, outline, vision and scan requests to the AlphaGeo gateway and passes the answers back. It does no image work itself (decision D1). Code: `app/api/v1/farm/gateway.mjs`, with its rules in `app/api/v1/farm/gateway/rules.mjs` and the owner record in `app/api/v1/farm/gateway/owners.mjs`.

## What it guarantees

**Every gateway call in these files has a deadline** (`DEADLINES` in `rules.mjs`):

| Call | Deadline | Then |
|---|---|---|
| Any JSON call (twins, signals, menu, parcel, outline, vision, job) | 20 s from sending to the last byte of the answer, both auth attempts included | 504 "not answering" |
| Scan | the same 20 s | 504 `scan_status_unknown`: "We could not confirm the scan started. Check your scans before starting another." (it may have started; not retried) |
| Progress stream, opening | 20 s until the gateway starts answering | 504 "not answering" (before the stream opens) |
| Progress stream, open | 120 s with no bytes at all from the gateway | the stream ends with only a comment line, **no `farm.error`** |

These are starting points, not measurements. 20 s matches the Meridian render cap in `farm/meridian.mjs`; the gateway's synchronous calls answer in seconds when healthy. A quiet or broken stream is not a verdict on the scan: the browser's scan runner (`src/crm/lib/scan-jobs.ts` `driveJob`) treats any `farm.error` as final, and a stream that just ends as "check the twin, then reconnect". So only the gateway's own `farm.error` ends a scan. Our 15 s heartbeat keeps the browser's connection alive meanwhile. A scan stream has no overall limit; a stream frame that grows past 1 MB without a break is let go.

**The customer id the gateway sees is always the session's.**
- Scan: `tenant_id` is set from the signed-in customer.
- Every body (scan, outline, vision): any key that names a customer or account (`tenant`, `tenant_id`, `tenantId`, `tenant-id`, `customer`, `customer_id`, `account_id`, `org_id`, `organization_id`, any case) is removed **at any depth** before forwarding, and `__proto__` keys are dropped.
- Query strings (signals, menu): the same keys are removed.

**An AOI or job id is answered only for the customer who registered or started it.** The gateway does not scope twins, jobs or job events by customer, so the relay records the AOI and job ids named in the gateway's yes to `aoi/from-geom`, `scan` and `vision/*` as the asking customer's (`owners.mjs`). Twins, job and job-event reads, and a scan naming an `aoi_id`/`aoiId`, answer 404 `not_found` to anyone else, and the gateway is not asked. Everyone in the account can read the account's ids, except a person limited to one supplier, who reads only ids started by someone limited to that same supplier. The record is kept:
- in `farm.gateway_ref` when that table exists (proposed migration: `app/api/v1/farm/gateway/gateway_ref.sql`, not yet in `db/sql`); and
- always in the process's memory for 24 hours (at most 20,000 ids), so the relay is safe and works before the table exists. Without the table, a restart forgets the ids and their owners then get 404 (fails closed).

**Ids from the address** must be 1 to 128 of `A-Z a-z 0-9 _ . : -` and not `.` or `..`, else 400 `invalid_id`. The job id is no longer written into the stream.

**Answers are honest and say nothing internal.**
- 2xx: the gateway's bytes pass through unchanged; 200, 201 and 202 keep their status (a vision 202 `{jobId}` now reaches the browser as 202), any other 2xx is 200.
- 4xx: passed on with the same status. The error code is the gateway's own only when it is a short lower-case word (`bbox_too_large`, `unknown_aoi_or_no_bbox`), else `<route>_rejected`. The gateway's sentence (`message`/`detail`, or FastAPI's validation `msg`s) is passed as `detail` only when it is one line of at most 300 plain characters with nothing that looks internal (addresses, ports, `://`, secrets, tracebacks, file names, SQL, long hex or UUID-like ids). Otherwise it is dropped and the raw text goes to nobody but the log for 5xx.
- 401, 403 and 407 from the gateway are about **our server's** credentials. Passing them on would make the browser think the person was signed out, so they become "not answering".
- 5xx, any other status, an unreachable gateway or a deadline: `{ success:false, error:'gateway_not_answering', detail:'The scanning service is not answering. Try again in a few minutes.' }` with 502 (504 for a deadline). Hosts, ports, tokens and tracebacks go to the server log (`[farm/gw] …`), never to the browser.
- Progress stream refused by the gateway (a 4xx other than 408/429): a 200 stream with one `farm.error` event `{type, error, message}` (message: the gateway's plain sentence, or "The scanning service has no record of this scan." for 404). This keeps the browser's scan runner ending the scan at once, as it did before; a JSON 404 would make it retry for 12 minutes. 5xx, 408, 429 and timeouts are answered as JSON failures, which the runner retries.
- Vision 404 is still `vision_not_available` (the endpoint is not deployed yet); `gateway_unconfigured` (503) is unchanged and comes before any id check.

**Who may do what.** Scan, outline and vision need the farm write permission (`farm.profile.write` / `farm:onboard`): vision makes the gateway do real work (SAM2/YOLO, fresh satellite fetches), so a viewer can no longer run it. Reads need `farm.profile.read`.

**Input.** POST bodies must be a JSON object (400 `invalid_json` / `body_must_be_json_object`), at most 1 MB for an outline and 256 KB otherwise (`payload_too_large`); a pin must be on the globe; an address is at most 300 characters.

**No database transaction is held across a gateway call.** The owner record is one short transaction before (the check) or after (the record) a gateway call. `farm/reports.mjs` builds a report before it opens the storing connection (`buildAndStoreReport`), and no report kind calls the gateway today.

## Left out, and why

- **Gateway calls in `api/server.mjs`** (the detections/leaks relay through `gatewayFetch`, the harvest refresh and the harvest job-event stream) are not in this file set and still have no deadline. The exact change is in the report under "needs from platform".
- **No per-account limit** on how often scan or vision can be asked. It needs a count kept per account (`acrossAccount`); left for a later change.
- **`farm/meridian.mjs`** has no importers. It already has a 20 s deadline and holds no transaction, so it was left as it is rather than deleted; delete it when nobody plans to use it.
- No retry: a timed-out scan might have started on the gateway, and starting it again could charge for two.
- The size of a gateway's JSON answer is not capped (twins may be large; no measurement yet).
- The gateway itself is not checked: whether it needs a customer id on outline and vision calls, and whether its 4xx bodies look as assumed.

## Tests

- `app/tests/unit/relay.test.mjs`: the rules (customer keys at any depth, ids, codes and sentences, leaks dropped, the scan timeout answer, the stream refusal event).
- `app/tests/integration/relay.test.mjs`: the real `/api/v1` router and sign-in against a stand-in gateway: customer ids, another customer's AOI/job ids (404, gateway not asked), a supplier-limited person, odd ids sent raw, the owner table (run from `gateway_ref.sql`) surviving a "restart", 4xx with internal words, 202, 5xx, all deadlines, the quiet and broken stream, viewer and capability refusals. The harness pins the API process to a gateway that does not exist, so this test runs the router in its own process with the gateway address pointed at the stand-in, and shortens `DEADLINES` there.

## Settings

No new settings. It reads the existing `ALPHAGEO_GATEWAY_ORIGIN` (or `ALPHAGEO_HARVEST_BASE`), `ALPHAGEO_HARVEST_TOKEN` and `ALPHAGEO_GATEWAY_BASIC`.
