# syntax=docker/dockerfile:1.7
# =============================================================================
# Report.Farm production image: the Node API, the built screens and the Python
# crop and land readers, in one image used for both the web and the worker process.
# Ported from RWR's mvp/Dockerfile. Prepared, not yet built or deployed anywhere.
# -----------------------------------------------------------------------------
#   deps       every npm package (needed for `vite build`)
#   prod-deps  production npm packages only (what the runtime ships)
#   build      gen-role-pack (farm) + vite build -> dist/, source maps removed
#   readers    a Python venv with the crop and land readers' packages
#   site       Caddy with the built screens: the proxy in deploy/compose.yml
#   runtime    (default) node api/server.mjs as the unprivileged `node` user, tini as PID 1
#
# BUILD CONTEXT = app/. The API imports one folder from outside app/:
#   api/v1/index.mjs -> ../../../packages/config/verticals/index.mjs
# so the repo-root packages/config is passed as a NAMED build context:
#
#   docker build -f app/Dockerfile --build-context config=packages/config app
#   (deploy/compose.yml declares it as additional_contexts.config)
#
# Layout inside the image mirrors the repository, so every relative path resolves:
#   /srv/app               app/ (api/, services/, dist/, node_modules/)
#   /srv/packages/config   packages/config
# No secrets are baked in: .env* is excluded by .dockerignore and every credential
# arrives as an environment variable at run time (deploy/compose.yml).
# =============================================================================

# Node 24: the version CI uses (.github/workflows/ci.yml) and the one the tests run on.
ARG NODE_VERSION=24

FROM node:${NODE_VERSION}-bookworm-slim AS base
ENV NPM_CONFIG_UPDATE_NOTIFIER=false \
    NPM_CONFIG_FUND=false \
    NPM_CONFIG_AUDIT=false \
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
WORKDIR /srv/app

# ---- deps: everything, for the build ----------------------------------------
FROM base AS deps
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci

# ---- prod-deps: what the runtime ships ---------------------------------------
FROM base AS prod-deps
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev

# ---- build: screens -> dist/ -------------------------------------------------
FROM base AS build
# The `prebuild` hook (scripts/gen-role-pack.mjs) writes the farm role pack from
# packages/config; without RWR_VERTICAL=farm it would write RWR's.
ENV RWR_VERTICAL=farm \
    NODE_OPTIONS=--max-old-space-size=4096
COPY --from=deps /srv/app/node_modules ./node_modules
COPY --from=config . /srv/packages/config
COPY . .
# vite.config.js builds source maps; they are not published (decision in docs/15_DEPLOYMENT.md).
RUN npm run build && find dist -name '*.map' -type f -delete

# ---- readers: Python packages for services/crop-reader and services/land-reader
FROM base AS readers
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 python3-venv \
 && rm -rf /var/lib/apt/lists/*
COPY services/crop-reader/requirements.txt /tmp/crop-reader.txt
COPY services/land-reader/requirements.txt /tmp/land-reader.txt
RUN python3 -m venv /opt/readers \
 && /opt/readers/bin/pip install --no-cache-dir --upgrade pip \
 && /opt/readers/bin/pip install --no-cache-dir -r /tmp/crop-reader.txt -r /tmp/land-reader.txt \
 && /opt/readers/bin/python -c "import numpy, rasterio, shapely, requests"

# ---- site: the proxy, with the built screens ---------------------------------
# Its Caddyfile is mounted from deploy/Caddyfile, so a config change needs no rebuild.
FROM caddy:2-alpine AS site
COPY --from=build /srv/app/dist /srv/site

# ---- runtime (default target) --------------------------------------------------
FROM node:${NODE_VERSION}-bookworm-slim AS runtime
# tini is PID 1: it passes SIGTERM on to node and reaps the reader processes node
# starts, so `docker stop` is a clean shutdown. python3 must be the same version the
# readers stage built its venv with (same base image, so it is).
RUN apt-get update \
 && apt-get install -y --no-install-recommends tini python3 ca-certificates \
 && rm -rf /var/lib/apt/lists/*

# PYTHON_BIN is what the API starts the readers with (api/v1/farm/scans/adapters.mjs,
# api/v1/farm/land/sources.mjs). The rasterio wheels look for certificates where
# Debian does not keep them; CURL_CA_BUNDLE points them at Debian's.
ENV NODE_ENV=production \
    PORT=4100 \
    RWR_VERTICAL=farm \
    PYTHON_BIN=/opt/readers/bin/python \
    PYTHONDONTWRITEBYTECODE=1 \
    CURL_CA_BUNDLE=/etc/ssl/certs/ca-certificates.crt \
    NPM_CONFIG_UPDATE_NOTIFIER=false
WORKDIR /srv/app

COPY --from=readers /opt/readers /opt/readers
# The code is owned by root and only readable by the `node` user the app runs as, so a
# bug that lets a request write a file cannot change the code that runs next.
COPY --from=prod-deps /srv/app/node_modules ./node_modules
COPY --from=config . /srv/packages/config
COPY package.json ./
# API, migrations (api/v1/db/sql) and email templates all live under api/.
COPY api ./api
COPY services ./services
# Run on the server by staff: giving the first person access (docs/13_SIGN_IN.md).
# It imports scripts/lib/safety.mjs, so that folder ships with it.
COPY scripts/grant-access.mjs ./scripts/grant-access.mjs
COPY scripts/lib ./scripts/lib
# FEMA's building files: the loader and the yearly refresh, run by staff on the server
# (docs/core/hosted-demo-plan.md, "F2"; docs/features/structures.md). They need only
# scripts/lib and pg. FEMA's zips need GDAL or fema-convert.py's pyogrio, which the image
# does not have: convert them to .geojsonl on the host first. The demo loader
# (scripts/demo) is NOT shipped: it is for the development machine only.
COPY scripts/data ./scripts/data
COPY --from=build /srv/app/dist ./dist

# The only places the app writes, each a volume in deploy/compose.yml:
#   uploads    UPLOAD_DIR / GIS_UPLOAD_DIR (default ./uploads)
#   /srv/eox-tiles  EOX_TILE_CACHE_DIR, the EOX satellite tile cache (docs/core/eox-tile-cache.md)
# A new named volume takes its owner from the folder here, so node can write to it.
RUN mkdir -p /srv/app/uploads /srv/eox-tiles && chown node:node /srv/app/uploads /srv/eox-tiles

USER node
EXPOSE 4100

# /readyz answers 200 only when the database answers. node (not curl): no extra package.
HEALTHCHECK --interval=15s --timeout=5s --start-period=40s --retries=5 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||4100)+'/readyz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "api/server.mjs"]
