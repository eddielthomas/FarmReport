// =============================================================================
// lib/settings-catalogue.mjs: every setting (environment variable) the code reads.
// -----------------------------------------------------------------------------
// One line each: who reads it, whether a production server needs it, whether it is a
// secret, and what happens without it. tests/unit/settings-catalogue.test.mjs fails when
// the code reads a name that is not here, or app/.env.example leaves one out.
//
//   need:  required   NODE_ENV=production refuses to start without it (requiredProblems)
//          wanted     starts, but a part does not work without it
//          optional   has a safe default, or switches something extra on
//          stack      set by deploy/compose.yml or the Dockerfile, not by hand
//          dev        development, tests or local scripts only; never on a server
//          ops        the backup tool (scripts/ops), not the API
//
// Pure: nothing here connects. See docs/15_DEPLOYMENT.md, "Every setting".
// =============================================================================

const S = (need, about, extra = {}) => Object.freeze({ need, about, secret: false, ...extra });
const secret = { secret: true };

export const SETTINGS = Object.freeze({
  // --- the process -------------------------------------------------------------
  NODE_ENV: S('stack', "production on a server; development on a laptop (anything else counts as production, test as tests)"),
  PORT: S('stack', 'port the API listens on (5180 by default; 4100 in the image)'),
  API_HOST: S('optional', 'address to listen on; default every interface in production, 127.0.0.1 otherwise'),
  RWR_VERTICAL: S('stack', 'product pack; must be farm in production'),
  OPERATIONSOS_VERTICAL: S('optional', 'older name for RWR_VERTICAL'),
  MIGRATE_ON_BOOT: S('stack', '0 = the API does not run migrations at start (the stack runs them in its migrate step)'),
  TRUST_PROXY: S('stack', '1 behind one proxy you control (reads X-Forwarded-For), 0 with none'),
  HEALTH_TOKEN: S('optional', '16+ characters; sent as X-Health-Token, /readyz adds detail', secret),
  PYTHON_BIN: S('stack', 'Python that runs the crop and land readers (python by default)'),
  PYTHONPATH: S('optional', 'passed to the reader processes'),
  CROP_READER_SCRIPT: S('optional', 'path of the crop reader (default services/crop-reader)'),
  LAND_READER_SCRIPT: S('optional', 'path of the land reader (default services/land-reader)'),
  CROP_READER_THREADS: S('optional', 'threads the crop reader may use'),
  ELEVATION_TILES: S('optional', 'elevation tile source the land reader uses'),

  // --- database ------------------------------------------------------------------
  PGHOST: S('required', 'database host'),
  PGPORT: S('required', 'database port'),
  PGDATABASE: S('required', 'database name'),
  PGUSER: S('required', 'database login (farm_api in the stack)'),
  PGPASSWORD: S('required', 'its password', secret),
  PGSSLMODE: S('optional', 'disable | require | verify-ca | verify-full; set for a database across a network'),
  PGSSLROOTCERT: S('optional', "CA file for PGSSLMODE, or 'system'"),
  PGPOOL_MAX: S('optional', 'connections per process (10)'),
  PGPOOL_MAX_DEDICATED: S('optional', 'connections per dedicated customer database (5)'),

  // --- addresses -------------------------------------------------------------------
  APP_ORIGIN: S('required', 'https address of the screens and API'),
  CORS_ORIGIN: S('optional', 'one https origin; unset = APP_ORIGIN; never * in production'),
  CSP_MODE: S('optional', "enforce or report: the Content Security Policy is enforced, or only reported. Unset: enforce on a server, report in development. Any other word stops the server outside development. deploy/compose.yml gives the proxy the same value"),
  PUBLIC_BASE_URL: S('wanted', 'address written into emails and shared links'),

  // --- sign-in ---------------------------------------------------------------------
  OIDC_ISSUER_URL: S('required', 'https address of the Keycloak realm'),
  OIDC_CLIENT_ID: S('required', 'Keycloak client (report-farm)'),
  OIDC_CLIENT_SECRET: S('required', 'its secret', secret),
  JWT_SECRET: S('required', '32+ characters; signs the pilot access pass', secret),
  JWT_TTL_SEC: S('optional', 'access pass lifetime in seconds (8 hours)'),
  KEYCLOAK_ISSUER_URL: S('optional', 'inherited portal invites: Keycloak realm address'),
  KEYCLOAK_ADMIN_CLIENT_ID: S('optional', 'inherited portal invites and registration approval: service client'),
  KEYCLOAK_ADMIN_CLIENT_SECRET: S('optional', 'its secret', secret),
  ALLOW_SELF_REGISTRATION: S('optional', 'inherited registration page with an access code'),
  SELF_SIGNUP: S('optional', '1 = strangers may open an account (needs Turnstile and the card check); 0 by default'),
  TURNSTILE_SITE_KEY: S('wanted', 'Cloudflare Turnstile site key (sign-up page)'),
  TURNSTILE_SECRET_KEY: S('wanted', 'Turnstile secret; without it the contact form refuses messages and self sign-up is off', secret),
  TURNSTILE_VERIFY_URL: S('dev', 'test stand-in for Turnstile; refused in production'),
  ACCESS_GATE: S('optional', '1 = the pilot passcode gate on pages Node serves; off'),
  RWR_ACCESS_PASS_TTL_SEC: S('optional', 'pilot pass lifetime (1 hour)'),
  RWR_VENDOR_SCOPE_ENFORCE: S('optional', 'inherited vendor scoping switch'),
  RWR_VENDOR_SCOPE_VERBOSE: S('optional', 'inherited vendor scoping log switch'),
  SOCKET_RECHECK_MS: S('optional', 'how often live chat rechecks a signed-in person'),

  // --- stored secrets ----------------------------------------------------------------
  RWR_LOCAL_KEK: S('required', '32 random bytes, base64; encrypts stored connection tokens. Keep a copy with the backups', secret),
  RWR_KEK_PROVIDER: S('optional', 'which key store opens stored tokens (local by default)'),
  WEBHOOKS_SECRET_KEY: S('wanted', '32+ characters; without it customers cannot add webhooks', secret),
  WEBHOOKS_DENY_HOSTS: S('optional', 'comma-separated host names webhooks may never be sent to'),
  WEBHOOKS_TEST_RECEIVER: S('dev', 'lets webhooks reach a private address (tests)'),

  // --- email -------------------------------------------------------------------------
  RESEND_API_KEY: S('wanted', 'Resend key; without it no email is sent', secret),
  EMAIL_FROM: S('wanted', 'sender, on a domain verified with Resend'),
  EMAIL_REPLY_TO: S('optional', 'reply address'),
  EMAIL_INTERNAL_TO: S('optional', 'where contact messages and staff notices go'),
  EMAIL_RESEND_DISABLED: S('dev', 'pretends to send email'),
  EMAIL_DRAIN_DISABLED: S('stack', '1 on web: the worker sends the email outbox'),
  EMAIL_DRAIN_BATCH: S('optional', 'emails per outbox pass (50)'),
  EMAIL_DRAIN_CLAIM_TTL: S('optional', 'seconds an outbox claim lasts (120)'),
  EMAIL_DRAIN_MAX_ATTEMPTS: S('optional', 'tries before an email is set aside (5)'),

  // --- background work (worker only in the stack) --------------------------------------
  SCAN_WORKER: S('stack', '1 on the worker: scans, history, weather, land, feature workers'),
  REPORT_SCHEDULER_ENABLED: S('stack', '0 on web: the worker sends scheduled reports'),
  REPORT_SCHEDULER_INTERVAL_MS: S('optional', 'scheduler pass interval (60 s)'),
  EVENT_DISPATCH: S('stack', '0 on web: the worker delivers events'),
  ACCOUNT_ERASER: S('stack', '0 on web: the worker erases closed accounts'),
  HISTORY_BACKFILL_PER_HOUR: S('optional', 'past-season readings per hour'),
  DATA_EXPORT_AT_ONCE: S('optional', 'data exports built at the same time'),
  DATA_EXPORT_MAX_BYTES: S('optional', 'largest data export'),
  DATA_EXPORT_MAX_ROWS: S('optional', 'most rows in a data export'),

  // --- billing -------------------------------------------------------------------------
  STRIPE_SECRET_KEY: S('wanted', 'Stripe key (sk_test_ for test mode); without it billing and self sign-up are off', secret),
  STRIPE_WEBHOOK_SECRET: S('optional', 'Stripe webhook signing secret; with STRIPE_SECRET_KEY', secret),
  STRIPE_API_BASE: S('dev', 'Stripe stand-in address (tests)'),
  STRIPE_PROMOTION_CODES: S('optional', '1 = checkout accepts promotion codes'),
  TRIAL_CARD_SECRET: S('wanted', '32+ characters; the trial card check. Without it self sign-up is off', secret),
  BILLING_SUCCESS_URL: S('optional', 'after checkout (default APP_ORIGIN/…)'),
  BILLING_CANCEL_URL: S('optional', 'after a cancelled checkout'),

  // --- outside services --------------------------------------------------------------------
  ALPHAGEO_GATEWAY_ORIGIN: S('optional', 'AlphaGeo gateway https://host; with ALPHAGEO_HARVEST_TOKEN'),
  ALPHAGEO_HARVEST_TOKEN: S('optional', 'gateway token', secret),
  ALPHAGEO_HARVEST_BASE: S('optional', 'gateway harvest path prefix'),
  ALPHAGEO_GATEWAY_BASIC: S('optional', 'gateway basic-auth pair, if it asks for one', secret),
  ALPHAGEO_FARM_CLAIM_KEY: S('optional', 'key for farm claims on the gateway', secret),
  ALPHAGEO_MERIDIAN_TIMEOUT_MS: S('optional', 'gateway call timeout (20 s)'),
  ALPHAGEO_AUTO_INGEST: S('stack', "RWR leak-detection feed; 0 in production"),
  ALPHAGEO_INGEST_INTERVAL_MIN: S('optional', 'its interval'),
  ASTERRA_AUTO_INGEST: S('stack', 'RWR ASTERRA feed; 0 in production'),
  ASTERRA_BASE_URL: S('optional', 'ASTERRA address'),
  ASTERRA_USERNAME: S('optional', 'ASTERRA login'),
  ASTERRA_PASSWORD: S('optional', 'ASTERRA password', secret),
  ASTERRA_INGEST_INTERVAL_MIN: S('optional', 'its interval'),
  HARVEST_DEFAULT_BBOX: S('optional', 'inherited harvest relay default area'),
  HARVEST_SUB_PROJECT_ID: S('optional', 'inherited harvest relay project'),
  ANTHROPIC_API_KEY: S('optional', 'the farm assistant; without it the assistant is unavailable', secret),
  ANTHROPIC_BASE_URL: S('dev', 'assistant stand-in address (tests)'),
  ASSISTANT_MODEL: S('optional', 'assistant model name'),
  ASSISTANT_DAILY_QUESTIONS: S('optional', 'questions per account per day'),
  ASSISTANT_TIMEOUT_MS: S('optional', 'assistant timeout'),
  NWS_CONTACT: S('wanted', 'website or email the US weather service can reach us at'),
  NOMINATIM_URL: S('wanted', "our own Nominatim (http://nominatim:8080 in the stack); without it Find my farm's address search is off"),
  NOMINATIM_PER_MINUTE: S('optional', 'address lookups per account per minute (30)'),
  NOMINATIM_PUBLIC_FALLBACK: S('dev', "1 = address lookups on OpenStreetMap's public server when NOMINATIM_URL is unset; refused outside development"),
  NOMINATIM_CONTACT: S('dev', "website or email for the public server's User-Agent (its policy asks for one)"),
  OSRM_URL: S('optional', 'our own OSRM router (lib/osm-services.mjs); without it the field directions map draws a straight line. Unset in development: the public demo router; its address is refused outside development'),
  OVERPASS_URL: S('optional', "our own Overpass API, ending /api (lib/osm-services.mjs); without it the staff 2D map's pipe layer shows recorded pipes only. Unset in development: overpass-api.de; its address is refused outside development"),
  NWS_BASE_URL: S('optional', 'weather service address'),
  NASA_POWER_BASE_URL: S('optional', 'NASA POWER address'),
  NOAA_MAPS_BASE_URL: S('optional', 'NOAA map services address'),
  USDM_BASE_URL: S('optional', 'US Drought Monitor address'),
  CROP_MAP_URL: S('optional', 'USDA cropland map address'),
  SOIL_DATA_URL: S('optional', 'USDA soil data address'),
  FEMA_NFHL_URL: S('optional', 'FEMA flood map address'),
  USGS_HYDRO_URL: S('optional', 'USGS hydrography address'),
  STRUCTURES_PLACES_URL: S('optional', 'places source address'),
  STRUCTURES_WATER_URL: S('optional', 'water features source address'),

  // --- files -----------------------------------------------------------------------------
  UPLOAD_DIR: S('optional', 'local folder for uploaded files (./uploads/files)'),
  UPLOAD_MAX_BYTES: S('optional', 'largest upload (10 MB)'),
  GIS_UPLOAD_DIR: S('optional', 'local folder for map uploads (./uploads/gis)'),
  GIS_UPLOAD_MAX_BYTES: S('optional', 'largest map upload (50 MB)'),
  MINIO_ENDPOINT: S('optional', 'S3-compatible store host (field uploads). Unset = not used; set = the keys below are required'),
  MINIO_PORT: S('optional', 'its port (9000)'),
  MINIO_SSL: S('optional', 'true for https'),
  MINIO_ACCESS_KEY: S('optional', 'its access key; required with MINIO_ENDPOINT in production', secret),
  MINIO_SECRET_KEY: S('optional', 'its secret key; required with MINIO_ENDPOINT in production', secret),
  MINIO_FIELD_BUCKET: S('optional', 'bucket for field uploads'),
  MINIO_REGION: S('optional', 'region (us-east-1)'),
  FIELD_UPLOAD_MAX_BYTES: S('optional', 'largest field upload (50 MB)'),
  FIELD_SPOOFING_DRIFT_M: S('optional', 'metres a field photo may be from its job'),
  EOX_TILE_CACHE_DIR: S('optional', 'folder for the EOX satellite tile cache (app/infra/data/eox-tiles); on a server the eox_tiles volume, /srv/eox-tiles (deploy/compose.yml)'),
  EOX_TILE_CACHE_MAX_MB: S('optional', 'size cap of that cache; oldest tiles deleted past it (2048)'),
  EOX_TILE_FETCH_PER_SEC: S('optional', 'tile requests to EOX started per second, whole server (4)'),
  EOX_TILE_FETCH_CONCURRENCY: S('optional', 'tile requests to EOX at once, whole server (2)'),
  EOX_TILE_UPSTREAM: S('dev', 'EOX stand-in address (tests); ignored outside development'),
  FARM_FORECAST_GATEWAY: S('optional', '1 once the gateway owner has confirmed the forecast endpoint (docs/features/scan-forecast.md); off by default'),
  FARM_FORECAST_ADAPTER: S('dev', 'forecast stand-in adapter file (tests); ignored in production'),

  // --- development, tests and local scripts ---------------------------------------------------
  ALLOW_DEV_LOGIN: S('dev', 'demo sign-in without a password; refused outside development'),
  SKIP_ACCESS_GATE: S('dev', 'skips the pilot gate (old QA scripts)'),
  DEMO_PORTFOLIO: S('dev', 'demo accounts of public reference farms; refused outside development'),
  FARM_FEATURES_ONLY: S('dev', 'loads only some features (tests)'),
  FARM_FEATURES_EXTRA: S('dev', 'loads features from other folders (tests)'),
  FARM_RF2: S('optional', 'RF2 experimenter switch'),
  SCAN_ADAPTERS: S('dev', 'stand-in scan sources (tests)'),
  FARM_SCRIPT_ALLOW_REMOTE_DB: S('dev', 'lets a staff script use a database on another machine'),
  DEV_TEST_PLACES: S('dev', 'test runner parallelism'),
  DEV_TYPECHECK_PLACES: S('dev', 'type check parallelism'),
  NO_COLOR: S('dev', 'plain output from audit scripts'),
  API: S('dev', 'API address for smoke scripts'),
  API_BASE: S('dev', 'API address for the parity script'),
  BASE_URL: S('dev', 'site address for the screenshot script'),
  PREVIEW_URL: S('dev', 'site address for a QA script'),
  CHROME_PATH: S('dev', 'browser for QA scripts'),
  MLY_TOKEN: S('dev', 'Mapillary probe script token', secret),
  SUB_PROJECT_ID: S('dev', 'project for the parity script'),

  // --- backups (scripts/ops/backup.mjs; docs/core/backups.md) -----------------------------------
  BACKUP_DIR: S('ops', 'folder for dumps, readable by its user only'),
  BACKUP_KEEP_DAYS: S('ops', 'days dumps are kept (35, the owner\'s decision)'),
  BACKUP_PG_BIN: S('ops', 'folder of pg_dump / pg_restore'),
  BACKUP_KEYCLOAK_DATABASE_URL: S('ops', 'the Keycloak database to dump as well', secret),
  BACKUP_ENCRYPTION_KEY: S('ops', 'encrypts off-box copies. Keep two copies off the server', secret),
  BACKUP_S3_ENDPOINT: S('ops', 'off-box store address'),
  BACKUP_S3_BUCKET: S('ops', 'off-box bucket'),
  BACKUP_S3_REGION: S('ops', 'off-box region'),
  BACKUP_S3_ACCESS_KEY: S('ops', 'off-box access key', secret),
  BACKUP_S3_SECRET_KEY: S('ops', 'off-box secret key', secret),
});

export const REQUIRED_IN_PRODUCTION = Object.freeze(Object.keys(SETTINGS).filter((k) => SETTINGS[k].need === 'required'));

const isSet = (v) => v != null && String(v).trim() !== '';

// Only for NODE_ENV=production exactly: a laptop, a test run or a script with NODE_ENV
// unset is never stopped by this. → [sentence, …]; empty when nothing is missing.
// Names only, never values.
export function requiredProblems(env = process.env) {
  if (env.NODE_ENV !== 'production') return [];
  const out = [];
  const missing = REQUIRED_IN_PRODUCTION.filter((k) => !isSet(env[k]));
  if (missing.length) out.push(`required production settings are not set: ${missing.join(', ')} (docs/15_DEPLOYMENT.md)`);
  // Without its keys the file store client falls back to the development login.
  if (isSet(env.MINIO_ENDPOINT)) {
    const keys = ['MINIO_ACCESS_KEY', 'MINIO_SECRET_KEY'].filter((k) => !isSet(env[k]));
    if (keys.length) out.push(`MINIO_ENDPOINT is set, so ${keys.join(' and ')} must be too (otherwise the development login would be used)`);
  }
  return out;
}
