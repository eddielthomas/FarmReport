# RF2 gateway adapter: twin checks, attack tests, integration receipt

RF2 package E, 2026-12-23. Code: `app/api/v1/farm/gateway/twins-check.mjs` (pure checks),
`twinInventory()` appended to `app/api/v1/farm/gateway.mjs` (server-side only, no route).
Tests: `app/tests/unit/twins-check.test.mjs`, `app/tests/integration/relay-rf2.test.mjs`.

## What it does

A Node port of the RF2 kit's `gateway.py` (`get` + `connect`). RF2 server code asks:

```js
const r = await twinInventory(req, { aoiId, projectId });
// { ok: true, aoiId, projectId, inventory: { signals, rasters, orbiters, repeatedRasters } }
// { ok: false, reason }
```

It counts what the gateway's `farm.twin.v1` twin lists, and nothing more. The kit: *"Twin
inventory alone cannot certify a measurement."* No value is read from the twin; readings come
from the scoped readers (crop health, farm instruments). A list the twin does not carry is
`null` (unknown), never 0; an empty list is 0. A scene listed twice is counted as listed, and
`repeatedRasters` says how many entries repeat an earlier id.

### Checks, in order (before the gateway is called)

| Check | Refusal |
|---|---|
| `FARM_RF2=1` | `off` |
| a customer on the request | `not_allowed` |
| AOI matches `[A-Za-z0-9_-]{1,128}` (the kit's rule), project is an id | `bad_request` |
| the customer may use `gateway-scan` | `not_allowed` |
| gateway origin and token set | `gateway_unconfigured` |
| the AOI was registered by this customer (and supplier) (`gateway/owners.mjs`) | `not_found` |
| the signed claim is configured (`ALPHAGEO_FARM_CLAIM_KEY`) | `claim_unconfigured` |

### Checks on the answer (`twins-check.mjs`)

| Check | Refusal |
|---|---|
| no redirect (fetch `redirect: 'manual'`; never followed) | `redirect` |
| status 200 (404 → `not_found`) | `upstream_refused` |
| content type `application/json` | `not_json` |
| at most 4,000,000 bytes (read no further than that + 1) | `too_large` |
| a JSON object | `malformed` |
| `schema === 'farm.twin.v1'` | `wrong_schema` |
| `active === true` | `inactive` |
| `aoiId` equals the AOI asked for | `wrong_aoi` |
| `String(projectId)` equals the project the server expects | `wrong_project` |
| deadline (`DEADLINES.callMs`, 20 s) | `timeout` / `unreachable` |

The caller gets only the reason code; the log gets the code and the gateway's status, never
the body, the token or the key.

### The expected project

`projectId` must come from the server's own records for that AOI, never from a browser. **The
app keeps no AOI → project record today** (`farm.gateway_ref` has tenant, kind, ref, supplier).
The gateway's twin takes `projectId` from `app_meta.aoi.project_id`; `claim.mjs` notes the
gateway fixes `farm:<customer>` for signals. Until the platform records the project when an AOI
is registered (or the gateway owner confirms the `farm:<customer>` rule for twins), RF2 code
has no honest value to pass, and `twinInventory` refuses a missing one (`bad_request`). It never
guesses.

## The board's attack tests (`relay-rf2.test.mjs`)

Against a stand-in gateway that verifies the claim like the real one is described to (HMAC
over `v1`/seconds/customer/METHOD/path, 300 s either way) and can refuse a reused claim:

| Board test | Result |
|---|---|
| tenant A/B crossover | other customer's AOI: `not_found`, relay 404, gateway not called |
| wrong project | `wrong_project`, also when the twin has none |
| revoked role | a revoked sign-in (jti in `iam.token_revocation`) gets 401, gateway not called; capability off: `not_allowed` / 403 |
| expired claim | gateway clock 10 min on refuses it: `upstream_refused`; relay 502 "not answering", nothing internal shown |
| forged farm | browser `x-farm-tenant`, `x-farm-claim` and `tenant_id` are not forwarded; the claim is the app's, for the session's customer; non-id AOIs never leave |
| (forged) captured claim | replayed for another AOI or another customer: `bad_signature` |
| replay | a gateway refusing a seen claim gives the app no data |
| missing AOI | gateway 404: `not_found`; never registered: `not_found` without a call; none given: `bad_request` |
| malformed payload | `malformed`, `not_json`, `too_large`, `wrong_schema`, `inactive`, `wrong_aoi` |
| empty raster list | `rasters: 0`; missing `signals`: `null` |
| duplicate scene | `rasters: 3, repeatedRasters: 1` |
| redirect | 301/302/307/308 refused; the redirect target is never called |

Not covered here: "new unit" and "daylight saving transition" (they belong to the readers, not
the twin inventory). **A fixture pass is not the integration receipt** (board).

## Findings for the platform (not changed: additive only)

1. **The existing relay follows redirects.** `callGateway()` and `jobEvents()` use fetch's
   default `redirect: 'follow'`. A same-origin redirect would carry the bearer token and the
   claim. `twinInventory` refuses them; the relay should too (`redirect: 'manual'`, answer
   "not answering").
2. **Claims have no nonce.** A claim is whole seconds + customer + method + path, accepted for
   300 s. An identical request replayed inside that window is indistinguishable from a real
   one. Replay protection would need a nonce or a seen-claim cache on the gateway.
3. **The existing relay has no size cap** on gateway answers (it buffers `upstream.text()`).
4. **No AOI → project record** (above).
5. `twinInventory` lives in `gateway.mjs`; RF2 features may import only `kit.mjs` and
   `_rf2/shared.mjs`. To use it from a feature, the platform must re-export it from one of those.

## Settings

`FARM_RF2=1`; `ALPHAGEO_GATEWAY_ORIGIN` (or `ALPHAGEO_HARVEST_BASE`); `ALPHAGEO_HARVEST_TOKEN`;
`ALPHAGEO_FARM_CLAIM_KEY`; capability `gateway-scan` on and in the plan. The token and key are
read on the server only and never logged.

## Integration receipt (to fill in once the owner sets the token and claim key)

The board asks for *one timestamped integration receipt*, first on a read-only development
tenant, against the deployed revision compared with the c37 isolated farm routes. Do not call
scan endpoints or change the gateway during this read-only demonstration. Fill in one per run:

```
RF2 GATEWAY INTEGRATION RECEIPT
Run at (UTC):                    YYYY-MM-DDTHH:MM:SSZ
Run by:                          <role, not a name>
App revision (git):              <commit>          branch: <branch>
Gateway revision (deployed):     <revision/tag>    compared with c37 farm routes: same | differs: <how>
Gateway origin:                  <https host only, pinned in deployment config>
ALPHAGEO_HARVEST_TOKEN set:      yes (value not recorded)
ALPHAGEO_FARM_CLAIM_KEY set:     yes (value not recorded)
FARM_RF2:                        1
Tenant used:                     read-only development tenant <slug>   (never a customer's)
Farm / AOI:                      <farm label> / <aoi id>   registered by this tenant: yes
Expected project (server-held):  <project id> (source: <where the server got it>)

1. Authorized twin read
   twinInventory result:         ok | <reason>
   inventory:                    signals=<n|null> rasters=<n|null> orbiters=<n|null> repeatedRasters=<n|null>
   gateway status / bytes:       200 / <n>
2. Refusals seen live (each: expected reason, seen reason, gateway called y/n)
   other tenant's AOI:           not_found / ___ / n
   wrong project:                wrong_project / ___ / y
   revoked sign-in:              401 / ___ / n
   claim with clock skew > 300 s: upstream_refused / ___ / y
   AOI unknown to gateway:       not_found / ___ / y
3. One observed record end to end
   reader / record id:           <crop or instrument reader> / <id>
   source-to-screen agreement:   value at source <v> <unit>, on screen <v> <unit>: agree | differ
   one private visit:            <action-card visit id>   one export: <export id>
4. Nothing returned to unauthorized callers: confirmed | not confirmed: <why>
5. Rollback check: FARM_RF2 unset → every RF2 route 404, twinInventory 'off': confirmed
Discrepancies (reported before interpreting):  <none | list>
Blocked by (if blocked):         <mapping or permission missing, exactly>
Receipt checksum (sha256 of this block above this line): <hash>
```

Live integration is **not** claimed until a receipt like this is complete.

## Tests

- `node --test tests/unit/twins-check.test.mjs` (15 pass, 2026-12-23)
- `node scripts/dev/test.mjs --features review-drafts tests/integration/relay-rf2.test.mjs` (18 pass, 2026-12-23)
- Existing, unchanged and still passing: `tests/integration/relay.test.mjs` (37 pass), `tests/unit/gateway-claim.test.mjs` (6 pass).
