#!/usr/bin/env bash
# =============================================================================
# Report.Farm backup for the single-host stack (deploy/compose.yml). Not scheduled:
# run it by hand, or add it to root's crontab yourself (docs/15_DEPLOYMENT.md).
#
#   deploy/backup.sh [folder]        default: $BACKUP_DIR or /var/backups/report-farm
#
# Writes, all readable by root only:
#   farm-<UTC time>.dump        pg_dump -Fc of the farm database (as farm_owner)
#   keycloak-<UTC time>.dump    pg_dump -Fc of Keycloak's database (accounts, passwords)
#   uploads-<UTC time>.tar.gz   the uploads volume (files kept on the server's own disk)
#   files-<UTC time>/           the field-upload bucket, only when MINIO_ENDPOINT is set
#                               in deploy/.env and the MinIO client `mc` is installed
#   SHA256SUMS-<UTC time>       checksums of the files above
# Left out on purpose: the eox_tiles volume (the EOX satellite tile cache, EOX_TILE_CACHE_DIR):
# every tile can be fetched from EOX again, and it may hold gigabytes. It is a volume of its
# own, never under /srv/app/uploads, so the uploads archive below cannot pick it up.
# Each dump is read back with pg_restore --list before it is kept. Then everything of
# that kind older than BACKUP_KEEP_DAYS (35 days, the owner's decision) is deleted. A
# run that fails stops before pruning, so a broken backup never deletes good ones.
#
# Copy the folder off the server (it holds every customer's data), and keep deploy/.env
# (above all RWR_LOCAL_KEK) somewhere separate: a dump without it cannot read stored
# connection tokens. Restore: docs/15_DEPLOYMENT.md, "Backups and restore".
# =============================================================================
set -euo pipefail

cd "$(dirname "$0")"
DIR="${1:-${BACKUP_DIR:-/var/backups/report-farm}}"
KEEP_DAYS="${BACKUP_KEEP_DAYS:-35}"
case "$KEEP_DAYS" in ''|*[!0-9]*) echo "BACKUP_KEEP_DAYS must be a whole number of days" >&2; exit 2 ;; esac
[ "$KEEP_DAYS" -ge 1 ] || { echo "BACKUP_KEEP_DAYS must be at least 1" >&2; exit 2; }

umask 077
mkdir -p "$DIR"
chmod 700 "$DIR"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
dc() { docker compose -f compose.yml "$@"; }
# A value from deploy/.env, without sourcing it (it is read by Compose, not by a shell).
setting() { sed -n "s/^$1=//p" .env 2>/dev/null | tail -n 1 | sed "s/^['\"]//; s/['\"]\$//"; }

made=()
dump() {   # database login
  local db="$1" login="$2" tmp="$DIR/.tmp-$1-$STAMP.dump" out="$DIR/$1-$STAMP.dump"
  dc exec -T postgres pg_dump -U "$login" -d "$db" -Fc > "$tmp"
  dc exec -T postgres pg_restore --list < "$tmp" > /dev/null
  mv "$tmp" "$out"
  made+=("$(basename "$out")")
  echo "dumped $db -> $out ($(du -h "$out" | cut -f1))"
}
trap 'rm -f "$DIR"/.tmp-*-"$STAMP".*' EXIT

dump farm farm_owner
dump keycloak keycloak

# Files on the server's own disk (UPLOAD_DIR, GIS_UPLOAD_DIR under /srv/app/uploads).
tmp="$DIR/.tmp-uploads-$STAMP.tar.gz"
dc exec -T web tar -C /srv/app/uploads -czf - . > "$tmp"
mv "$tmp" "$DIR/uploads-$STAMP.tar.gz"
made+=("uploads-$STAMP.tar.gz")
echo "saved the uploads volume"

# The field-upload bucket, when there is one.
endpoint="$(setting MINIO_ENDPOINT)"
if [ -n "$endpoint" ]; then
  if command -v mc > /dev/null; then
    port="$(setting MINIO_PORT)"; ssl="$(setting MINIO_SSL)"
    scheme=https; [ "${ssl:-true}" = "true" ] || scheme=http
    bucket="$(setting MINIO_FIELD_BUCKET)"; bucket="${bucket:-report-farm-field-uploads}"
    MC_HOST_rfbackup="$scheme://$(setting MINIO_ACCESS_KEY):$(setting MINIO_SECRET_KEY)@$endpoint:${port:-443}" \
      mc mirror --quiet "rfbackup/$bucket" "$DIR/files-$STAMP"
    echo "mirrored bucket $bucket"
  else
    echo "NOTE: MINIO_ENDPOINT is set but the MinIO client (mc) is not installed: the field-upload bucket was NOT copied" >&2
  fi
fi

( cd "$DIR" && sha256sum "${made[@]}" > "SHA256SUMS-$STAMP" )

# Prune: only after everything above worked (set -e), so the newest copies always stay.
find "$DIR" -maxdepth 1 -type f \( -name 'farm-*.dump' -o -name 'keycloak-*.dump' -o -name 'uploads-*.tar.gz' -o -name 'SHA256SUMS-*' \) \
  -mtime +"$KEEP_DAYS" -print -delete
find "$DIR" -mindepth 1 -maxdepth 1 -type d -name 'files-*' -mtime +"$KEEP_DAYS" -print -exec rm -rf {} +
echo "backup $STAMP complete in $DIR (kept $KEEP_DAYS days)"
