# Draft email to EOX: tile cache and offline farm packs

**Status:** draft for the owner to read, fill in and send from their own mailbox. Nothing has
been sent. Background: `docs/core/eox-tile-cache.md` (the cache, built and switched off, and the
offline pack design), `docs/core/data-credits.md` and `docs/core/map-tile-terms.md` (what EOX's
FAQ says, read 2026-12-28/29). EOX's Fair Use Policy and General Terms have not been read,
which is why the email asks for them.

Fill in every `[...]` before sending. Check the numbers still match `eox-tile-cache.md`.

---

**To:** cloudless@eox.at
**Subject:** Commercial use of s2cloudless 2016: server cache and offline farm packs

Dear EOX team,

We run [company name], a commercial web service for farms. Our maps use your EOxCloudless 2016
layer (`s2cloudless_3857`) from the free endpoint under CC BY 4.0. Every map shows the full
credit: "EOxCloudless https://cloudless.eox.at by EOX IT Services GmbH (Contains modified
Copernicus Sentinel data 2016), CC BY 4.0", with the licence linked.

Your FAQ says commercial apps may use the free 2016 endpoint "provided traffic is reasonable",
and suggests caching tiles on our own CDN or device. Before we go further, we would like your
written confirmation on two points.

**(a) A cache on our own server.** Our server would fetch each 2016 tile from your endpoint once,
store it, and serve it only to our signed-in customers, inside our app's maps. Requests to you
are rate-limited (at most 4 started per second and 2 at once), back off on 429 and 5xx answers,
honour Retry-After, and identify our service in the User-Agent. Zoom levels 0 to 15 only. The
credit stays on every map. We would never offer the tiles as a dataset or a download outside
the app. May we do this under the free endpoint?

**(b) Offline "farm packs" in a phone app.** A customer could download the tiles covering one of
their own farms, zoom 12 to 15 with a small margin, up to about 1,500 tiles per pack, for use
without signal inside our phone app. Packs would come from our cache (a), never directly from
your endpoint, and there would be a daily limit per account. The tiles stay inside the app,
are deleted with the farm or at sign-out, and the credit is shown in the app. Is this allowed
under the free 2016 endpoint, or does it need a commercial licence?

We would also be grateful if you could tell us:

1. What your Fair Use Policy says for these two uses, and where it is published.
2. Whether a paid licence is needed for (a) or (b), and if so its price and terms.
3. Whether there is a request rate or monthly volume you would like us to stay under.

Thank you for making the 2016 layer openly available.

Kind regards,

[sender name]
[role]
[company name, legal form and registered address]
[website]
[contact email]

---

## Notes for the owner (not part of the email)

- The numbers in (a) are the code's defaults (`EOX_TILE_FETCH_PER_SEC` 4,
  `EOX_TILE_FETCH_CONCURRENCY` 2, per API process). With more than one API process the
  settings must be divided so the total stays the same (`eox-tile-cache.md`, "Hosting").
- The 1,500-tile cap and the daily pack limit are design figures; packs are not built.
- Keep EOX's written answer with `data-credits.md` (EOX row) and switch the cache on only
  after it, if the answer for (a) is yes. Packs need a yes for (b).
- If EOX asks for traffic figures, the cache has none yet: it is switched off.
