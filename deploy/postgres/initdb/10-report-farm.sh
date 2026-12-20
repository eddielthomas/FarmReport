#!/bin/sh
# Runs once, when the postgres container starts on an empty data volume
# (the official image runs every file in /docker-entrypoint-initdb.d then).
# Creates the roles and databases: deploy/postgres/bootstrap.sql explains them.
# The image sources this file when it is not executable, so no `set -u` here: it
# would stay on for the rest of the image's own start-up script.
set -e
: "${FARM_OWNER_PASSWORD:?FARM_OWNER_PASSWORD is required}"
: "${FARM_API_PASSWORD:?FARM_API_PASSWORD is required}"
: "${KEYCLOAK_DB_PASSWORD:?KEYCLOAK_DB_PASSWORD is required}"
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
  -v farm_owner_password="$FARM_OWNER_PASSWORD" \
  -v farm_api_password="$FARM_API_PASSWORD" \
  -v keycloak_password="$KEYCLOAK_DB_PASSWORD" \
  -f /report-farm/postgres/bootstrap.sql
