# Database backups and the restore check

Written 2026-12-20, revised the same day after two reviews (see "Review fixes" at the end).
The scripts are written and tested. **Nothing is scheduled on any server**: someone has to
install the two jobs below. The hidden `internal` catalogue row was not changed.

| What | Where |
|---|---|
| Nightly backup | `app/scripts/ops/backup.mjs` |
| Restore check | `app/scripts/ops/restore-check.mjs` |
| The rules (pure, unit-tested) | `app/scripts/ops/backup-rules.mjs` |
| Disk, Postgres tools, encryption, off-box store | `app/scripts/ops/backup-lib.mjs` |
| Tests | `app/tests/unit/backups.test.mjs`, `app/tests/integration/backups.test.mjs` |

## What a backup is

For the farm database and the Keycloak (sign-in) database, each night:

1. A read-only snapshot is opened. Inside it the script counts the rows of every table and
   reads which migrations are applied (`public._migrations` for the farm database,
   Liquibase's `databasechangelog` for Keycloak). `pg_dump --format=custom --snapshot=…`
   then dumps that same snapshot, so the counts describe exactly what is in the dump.
2. `pg_dump` must exit 0, and then the whole archive is read back, data included
   (`pg_restore --file -` with the output thrown away). A dump with any part missing or
   unreadable fails here. (`pg_restore --list` alone is not enough: the table of contents is
   at the start of the file, so a dump cut short near its end still lists cleanly.) Its
   SHA-256 is taken and a record is written beside it: `<dump>.json` (checksum, size,
   versions, row counts, applied migrations). Only then is the dump renamed to its final name
   `<farm|keycloak>-YYYYMMDDTHHMMSSZ.dump`.
3. The dump and its record are encrypted (AES-256-GCM, key `BACKUP_ENCRYPTION_KEY`) and
   copied to S3-compatible storage as `<db>/<dump>.enc` and `<db>/<dump>.json.enc`. The
   record is encrypted too: its row counts say how many customers there are. Each copy is
   bound to the name it is stored under, so a copy moved or renamed in the bucket (even by
   someone without the key) no longer decrypts. **The dumps kept in `BACKUP_DIR` on the
   server are not encrypted**; they are protected by file permissions only (see Settings).
4. Old dumps are pruned, here and off the box (see Retention). Pruning covers every database
   that has dumps, whether or not it is still set up and whether or not tonight's dump worked.
5. `BACKUP_DIR/manifest.json` lists the dumps still on this machine: file, size, checksum,
   time, versions, number of tables and migrations, and where the off-box copy is.

Before all that, the run removes what a crashed or killed earlier run left: temporary files,
decrypted copies in `BACKUP_DIR/.restore-work`, and throwaway `<db>_restore_<time>`
databases of a restore check that was killed.

Exit codes, for whatever schedules it:

| Code | Meaning |
|---|---|
| 0 | Everything done |
| 1 | A dump failed. Pruning still ran; the newest dump of every database is always kept |
| 2 | A setting is wrong, `BACKUP_DIR` can be read by other users, or `pg_dump` is missing |
| 3 | Dumps made, but incomplete: no Keycloak database set, no off-box target set, or the off-box copy, pruning, the manifest or the clean-up failed |
| 4 | Another backup or restore check is running (see the lock, below) |

Each step that can fail on its own (off-box copy, pruning here, pruning off the box, the
manifest, clean-up) is reported in the log and in the final `result` line, and the run carries
on with the other steps.

**The lock** is the folder `BACKUP_DIR/.backup.lock`, with `owner.json` (process id, host
name, start time). It is taken over when that process is no longer running on this machine,
or when it is more than 12 hours old whatever its process id says (after a crash or a reboot
the id may belong to an unrelated process). **Have the scheduler alert when exit code 4
comes twice in a row**: one is normal contention, two means something is stuck.

Log lines go to stderr as `ts=… event=… key="value"`. No password or key is ever logged or
put on a command line: the database password goes to the tools through `PGPASSWORD`, and the
tools do not get the `BACKUP_*` settings at all (the encryption key, the store's keys).

## The restore check

`restore-check.mjs` takes the newest dump of each database (`--offbox`: the newest off-box
copy, downloaded and decrypted), and:

1. Drops any throwaway database a killed earlier check of that database left (`INFO … leftovers`).
2. Checks that the record belongs to this dump (same database, same file name).
3. Fails if the dump is more than 48 hours old, or dated more than an hour in the future: a
   drill that passes on a stale backup would hide that the nightly run stopped. 48 is our
   starting choice. Names dated in the future are never taken as "the newest".
4. Checks the SHA-256 against the record.
5. Checks the role can do the restore (see "The database roles"), and says so plainly if not.
6. Creates a new database `<source>_restore_<time>` on the same server, loads the dump into
   it (`pg_restore` writes SQL, `psql` runs it in one transaction and stops at the first
   error), and drops it afterwards, whatever happened. It only ever drops a name that ends
   in `_restore_<time>`, and refuses if that name already exists. It never writes to the
   source database. On SIGINT or SIGTERM it drops the throwaway database before stopping;
   after a hard kill (SIGKILL, power loss) the next backup or check drops it.
7. Compares the row count of every table with the record. They must match exactly: both come
   from the dump's own snapshot, so later activity on the live database cannot disturb it.
8. Compares the applied migrations with the record. For the farm database it also says
   (INFO, not a failure) how many migration files in the running code are newer than the
   backup; the server applies those when it starts.

It prints one `PASS|FAIL|INFO <db> <check> <detail>` line per check and `RESULT: PASS|FAIL`,
and keeps the result in `BACKUP_DIR/restore-checks/<time>.json`, whatever went wrong: an
error on one database becomes a FAIL line for it and the other databases are still checked.
Exits 0 (pass), 1 (a check failed), 2 (settings), or 4 (a backup is running). Those files
are the evidence for the `internal` row; nothing is written to the catalogue.

**What it proves:** the dump loads into Postgres and holds every row and migration it held
when it was taken. **What it does not prove:** that the app works on it (no API is started),
that the data was right in the first place, or how long a full restore of the live server
takes (the time to load is printed; that is a lower bound).

## Settings

Put these in a file readable only by the backup user (`chmod 600`), e.g.
`/etc/report-farm/backup.env`, and run
`node --env-file=/etc/report-farm/backup.env scripts/ops/backup.mjs`.

| Variable | Needed | Meaning |
|---|---|---|
| `BACKUP_DIR` | yes | Folder where dumps, records, the manifest and check results are kept. Must be readable by the backup user only (see below) |
| `PGHOST PGPORT PGUSER PGPASSWORD PGDATABASE` | yes | The farm database (the same names the API uses) |
| `BACKUP_KEYCLOAK_DATABASE_URL` | for a complete run | `postgres://user:password@host:5432/keycloak`, optionally `?sslmode=verify-full&sslrootcert=/path/ca.pem`. Any other `?` setting is refused. A remote host with no `sslmode` (and no `PGSSLMODE`) gets a warning in the log |
| `BACKUP_S3_ENDPOINT` | for a complete run | `https://…` of any S3-compatible store (plain `http` only to this machine, for tests) |
| `BACKUP_S3_BUCKET` `BACKUP_S3_ACCESS_KEY` `BACKUP_S3_SECRET_KEY` | with the endpoint | The bucket and a key allowed to put, get, list and delete in it, nothing more |
| `BACKUP_S3_REGION` | no | Default `us-east-1` |
| `BACKUP_ENCRYPTION_KEY` | with the endpoint | 32 random bytes, as 64 hex characters or base64: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` |
| `BACKUP_KEEP_DAYS` | no | Days dumps are kept, here and off the box. Default 35 (see below) |
| `BACKUP_PG_BIN` | no | Folder holding `pg_dump`, `pg_restore` and `psql` when they are not on the PATH |
| `PGSSLMODE` (`PGSSLROOTCERT`) | no | TLS to the farm database, e.g. `verify-full` for a managed Postgres; used by the tools and the node client alike |

Half an off-box setting is an error (exit 2), not "off": a typo must not silently stop copies
leaving the machine.

**`BACKUP_DIR` holds unencrypted dumps of all customer data and Keycloak's password hashes.**
Both scripts set their file-creation mask to 077, so everything they and the Postgres tools
write is readable by the backup user only (folders 700, files 600). On Linux and macOS they
refuse to run (exit 2) when `BACKUP_DIR` already exists and its group or other users have any
access: `chown backup: /var/backups/report-farm && chmod 700 /var/backups/report-farm`.
Windows is not checked (it uses ACLs; set them by hand).

### The database roles

| Job | Farm database | Keycloak database |
|---|---|---|
| Backup | superuser, **or** `BYPASSRLS` + `pg_read_all_data` (the second was tried by a reviewer; the tests here use a superuser) | owner of its tables, or `pg_read_all_data` (assumed) |
| Restore check | **superuser** | `CREATEDB` (assumed: not tried on a real Keycloak schema) |

The farm dump creates the `postgis` extension, which only a superuser may create (it is not
a "trusted" extension). A role without superuser fails the farm restore check every time, at
step 5, with a FAIL line that says so; it does not get half way. If the owner does not want a
superuser login on the backup job, the options are: run only the backup as the lesser role
and the restore check as a separate superuser job (two env files), or run the restore check
on a separate scratch Postgres server where the backup user is superuser (not built: the
check uses the source server today).

Without `BYPASSRLS` the backup fails loudly (exit 1, "query would be affected by row-level
security policy"); it never counts fewer rows than exist.

**Client tools:** `pg_dump` must be the server's major version or newer. Newer tools restoring
into an older server work: the one setting an older server refuses (`transaction_timeout`,
added to restore scripts from Postgres 17) is left out of the restore script's set-up for a
server older than 17. Tested here with 18.4 tools against the Postgres 16 test server. Use
client tools of at least 17.6 / 16.10, which protect `psql` against commands smuggled in a
dump (`\restrict`).

## Installing it (not done)

Suggested schedule (UTC), as cron lines for the backup user:

    30 2 * * *  cd /srv/report-farm/app && node --env-file=/etc/report-farm/backup.env scripts/ops/backup.mjs        2>>/var/log/report-farm/backup.log
    30 4 * * 0  cd /srv/report-farm/app && node --env-file=/etc/report-farm/restore.env scripts/ops/restore-check.mjs --offbox >>/var/log/report-farm/restore-check.log 2>&1

(`restore.env` is the same as `backup.env` but with the superuser login, if the two are kept
apart; see "The database roles".)

Something must watch the exit codes and tell a person when a run is not 0, and when 4 comes
twice in a row. Nothing here sends an alert. The restore check loads a full copy on the
database server: run it at a quiet hour, and make sure the server has room for a second copy
of the database. Kill a run that takes far longer than usual (an off-box store that hangs
makes the run hang): use SIGTERM first, so the restore check can drop its throwaway database.

## A real restore (by hand)

1. Stop the API (so nothing writes), then take the newest good dump: on this machine, or
   download `<db>/<dump>.enc` and `.json.enc` and decrypt them (`decryptFile` in
   `backup-lib.mjs`, with `BACKUP_ENCRYPTION_KEY` and the object's name, e.g.
   `farm/farm-20261220T023000Z.dump.enc`). Check the SHA-256 against the record.
2. Run the restore check on it first.
3. Create an empty database and load it: `pg_restore --no-owner --file - <dump> | psql -X -v ON_ERROR_STOP=1 --single-transaction -d <new>`.
   Point the API at it, start it, and it applies any newer migrations.
4. **Accounts closed after the dump was taken come back to life**: the restored copy does not
   know they were closed. Before opening the service, close them again (staff can see them in
   the audit log of the old server if it still exists, or in the `accountClosed` emails).
   This gap needs a platform change to close properly (see the report's needs list).

The data lost is everything since the newest dump: up to a day.

## Retention and the 30-day erase promise: owner decision

Customers are told, in two places, that a closed account is erased after 30 days:

- the close-account page, `app/src/crm/components/farm/CloseAccount.tsx:25`: "…kept for 30
  days in case this is a mistake, then erased for good";
- the signed-out notice, `app/src/crm/pages/Login.tsx:35`: "Its data is kept for 30 days,
  then erased."

The erase job (`iam/close-account.mjs`, `GRACE_DAYS = 30`) does that to the live database.
**Backups still hold the account until they are pruned.** With `BACKUP_KEEP_DAYS = N`:

- **While backups run without error**, an account's data is normally gone from every copy
  30 + N days after it was closed (65 days at the default 35).
- **The newest dump of each database is never pruned**, however old it is, so that a backup
  job that has stopped cannot prune itself down to nothing. If backups stop (or a database is
  no longer set up), that last dump, here and off the box, keeps every account it holds for
  as long as backups stay stopped. Exit codes 1 and 3 are the signs; that is when the promise
  is at risk.
- A restore from a dump taken before the erase brings the account back (see step 4 above).
- **Bucket versioning and object lock.** If the bucket keeps old versions (versioning) or
  locks objects (object lock / WORM, often sold for backups), deleting a copy only hides it:
  the data stays until the provider's own expiry. Either turn both off for this bucket, or
  set a lifecycle rule that permanently deletes non-current versions within a day or two.
  This is a setting at the storage provider, not in this code.

Choices, for the owner:

1. **Keep the wording, keep backups short.** Not possible strictly: any backup outlives the
   30 days. The closest is a short N (7 days: normally gone everywhere by day 37).
2. **Change the wording** (cautious, recommended), in both places and in the privacy notice:
   "…then erased for good. Copies in our backups are deleted within a further N days." Do not
   say "encrypted backups": the copies on our own server are protected by access controls,
   not encryption. With N = 35, that is 65 days in all.
3. **Longer history** (for example 90 days, or monthly copies kept a year) protects better
   against damage noticed late, but stretches the promise further.

The default of 35 days is a starting point taken from the earlier plan (daily copies, a
month and a bit of history), not a decision. It is one setting, `BACKUP_KEEP_DAYS`.

Also for the owner: where the off-box copies are kept (which provider, which country; it holds
all customer data, encrypted) and who pays for it; how much data may be lost (now up to a
day) and how long a restore may take; and whether the restore check may run with a superuser
login (see "The database roles").

## Secrets that must be kept off the server

A backup alone cannot bring the service back. Keep these in the owner's password manager (or
another place that does not burn with the server), and update the copy when one is rotated:

| Secret | Without it |
|---|---|
| `BACKUP_ENCRYPTION_KEY` | **Every off-box copy is unreadable.** Keep two copies in two places. |
| `BACKUP_S3_ACCESS_KEY` / `BACKUP_S3_SECRET_KEY` (and the storage account login) | The copies cannot be reached |
| `RWR_LOCAL_KEK` | Stored OAuth tokens (`lib/oauth-vault.mjs`) cannot be read |
| `WEBHOOKS_SECRET_KEY` | Webhook signing secrets cannot be read; customers' webhooks stop |
| `JWT_SECRET` | Everyone is signed out (recoverable, but plan for it) |
| `OIDC_CLIENT_SECRET`, `KEYCLOAK_ADMIN_CLIENT_SECRET` | Sign-in and account clean-up stop until reset in Keycloak |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Billing stops until reissued from Stripe |
| `RESEND_API_KEY`, `TURNSTILE_SECRET_KEY`, `MINIO_*`, `ALPHAGEO_HARVEST_TOKEN` | Email, sign-up checks, uploads or scans stop until reissued |
| Database passwords | Can be reset by whoever runs the database server |

## Not covered

- **Uploaded files** (MinIO buckets, and older uploads on local disk): not backed up here.
  They are not in Postgres. A copy of the field-upload bucket to the same off-box store is
  the obvious next step; it needs its own erase handling for closed accounts.
- **Keycloak in development** keeps its data in H2, not Postgres; there is nothing to dump
  until production runs Keycloak on its own Postgres database (`docs/13_SIGN_IN.md`). The
  tests use a stand-in, not a real Keycloak schema.
- **The AlphaGeo server** has its own data and no tested off-box backup either.
- **Point-in-time recovery** (WAL archiving): not set up. Up to a day can be lost.
- **Large dumps off the box:** copies over 64 MB go up in parts (the minio client does this);
  only single-part uploads were tested here, against a stand-in.
- **Timeouts:** an off-box store that hangs makes the run hang. The scheduler should kill a
  run that takes far longer than usual (SIGTERM first).
- **Local dumps are not encrypted at rest.** They rely on file permissions and on the
  server's disk encryption, if any.
- **Linux file permissions** (umask, the `BACKUP_DIR` refusal) are covered by a unit test of
  the rule only; the tests ran on Windows, where modes mean nothing.

## Outside services and libraries

No outside service is called by the code itself; the off-box store is whatever the owner
picks. The S3 calls use the `minio` npm client already in `app/package.json` (Apache-2.0,
https://github.com/minio/minio-js), which works with AWS S3, Backblaze B2, Wasabi, Cloudflare
R2, MinIO and others. TLS settings for node-pg follow its documented `ssl` option
(https://node-postgres.com/features/ssl). Nothing about customers is sent anywhere except the
encrypted copies.

## Tests

- `node --test tests/unit/backups.test.mjs` (23 tests): names, retention (including
  future-dated names), settings and TLS in the Keycloak address, scratch names and which
  leftovers may be dropped, comparisons, the manifest, encryption round-trip, tampering and
  the name binding, the restore-script filter, extensions in a table of contents, the lock's
  stale rule, folder modes, and that the tools never get the `BACKUP_*` secrets.
- `node scripts/dev/test.mjs tests/integration/backups.test.mjs` (11 tests): builds this run's
  own throwaway farm database (all migrations) and a stand-in Keycloak database, runs the real
  scripts against them and an in-memory S3 stand-in: dump, record, encrypted copy, restore
  check from here and from off the box, wrong key, a changed byte, a cut-short dump (a third,
  and 95% read back in full), pruning here and off the box (also for a database no longer set
  up and on a night the dump fails), a copy moved under another name and a future-dated one,
  leftovers of a killed check (made by hand, and by a real kill mid-restore), roles without
  superuser or without CREATEDB, an unknown role (no crash, the result still kept), settings
  errors, and the lock (live, dead, and a live id in a 13-hour-old lock). It creates two
  short-lived login roles on the test server and drops them. It never uses the development
  database. Skipped when the Postgres client tools are not found.

## Review fixes (2026-12-20)

Fixed: the restore-check role requirement is now stated plainly and checked up front; the
retention text no longer promises a bound the code does not keep; a killed check's throwaway
database and decrypted copies are cleaned up (next run, and on SIGINT/SIGTERM); files are
private (umask 077, `BACKUP_DIR` refused if loose); pruning covers every known database
whatever the night's outcome; any error in the restore check becomes a FAIL line and the
result file is still written, and backup steps report instead of crashing; the archive is
read in full instead of only listed; a stale lock is taken over after 12 hours; off-box
copies are bound to their name, records are checked against their dump, and future-dated
names are ignored; `sslmode`/`sslrootcert` in the Keycloak address are honoured; the tools
no longer get the `BACKUP_*` secrets.
