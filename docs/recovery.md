# Database backup and recovery

Medspread uses one SQLite database and one API process. Set `MEDSPREAD_DATABASE` to an absolute path. Without it, the API opens `medspread.sqlite` in its working directory, which is `apps/api` when using `npm run dev:api`.

## Before an upgrade

The API applies registered [TypeORM migrations](../apps/api/src/database/data-source.ts) at startup. Schema synchronization is disabled. Start the candidate revision against an isolated copy to test an upgrade. Keep the running revision and a verified pre-upgrade snapshot together so you can recover both application code and data.

Install the SQLite command-line shell (`sqlite3`). Its [online backup](https://www.sqlite.org/backup.html) captures a consistent snapshot, including committed changes in the WAL when WAL mode is in use. Set the paths below to your actual database and a new backup file in an existing private directory. Pause writes before the final pre-upgrade snapshot so it covers all changes up to the upgrade.

```powershell
$database = 'C:/medspread-data/medspread.sqlite'
$backup = 'C:/medspread-backups/medspread-before-upgrade.sqlite'
if (Test-Path -LiteralPath $backup) { throw 'Choose a new backup path' }
sqlite3 -bail -readonly -cmd '.timeout 10000' $database ".backup '$backup'"
if ($LASTEXITCODE -ne 0) { throw 'SQLite backup failed' }
$check = sqlite3 -bail -readonly $backup 'PRAGMA quick_check;'
if ($LASTEXITCODE -ne 0 -or $check -cne 'ok') { throw "Backup check failed. $check" }
```

Record the application revision, snapshot time, and database path. Keep a protected copy off the machine. Backups contain the same sensitive records as the database.

## Restore and verify

Choose the snapshot and matching API revision. A code rollback alone can leave an incompatible migrated database. Use a verified pre-upgrade snapshot to roll back. If writes resumed after the snapshot, determine which later records need recovery before switching.

Set `$backup` to your verified snapshot and restore to a fresh path. Keep the original snapshot available for another restore or migration attempt.

```powershell
$backup = 'C:/medspread-backups/medspread-before-upgrade.sqlite'
$restored = 'C:/medspread-data/medspread-restore.sqlite'
if (Test-Path -LiteralPath $restored) { throw 'Choose a new restore path' }
Copy-Item -LiteralPath $backup -Destination $restored -ErrorAction Stop
$integrity = sqlite3 -bail -readonly $restored 'PRAGMA integrity_check;'
if ($LASTEXITCODE -ne 0 -or $integrity -cne 'ok') { throw "Integrity check failed. $integrity" }
$foreignKeys = sqlite3 -bail -readonly $restored 'PRAGMA foreign_key_check;'
if ($LASTEXITCODE -ne 0 -or $foreignKeys) { throw "Foreign key check failed. $foreignKeys" }
```

On POSIX systems, use these equivalent backup and restore checks with private paths.

```sh
(
  set -eu
  umask 077
  database=/path/to/medspread-data/medspread.sqlite
  backup=/path/to/medspread-backups/medspread-before-upgrade.sqlite
  restored=/path/to/medspread-data/medspread-restore.sqlite
  test ! -e "$backup" && test ! -L "$backup" || exit 1
  sqlite3 -bail -readonly -cmd '.timeout 10000' "$database" ".backup '$backup'"
  check=$(sqlite3 -bail -readonly "$backup" 'PRAGMA quick_check;')
  test "$check" = ok
  test ! -e "$restored" && test ! -L "$restored" || exit 1
  cp "$backup" "$restored"
  integrity=$(sqlite3 -bail -readonly "$restored" 'PRAGMA integrity_check;')
  test "$integrity" = ok
  foreign_keys=$(sqlite3 -bail -readonly "$restored" 'PRAGMA foreign_key_check;')
  test -z "$foreign_keys"
)
```

1. Start the matching built API in a private environment with `MEDSPREAD_DATABASE` pointing to the restored copy, a free `MEDSPREAD_API_PORT`, and `MEDSPREAD_FCM_ENABLED=0`. Use the matching web build and sign-in configuration. Demo sign-in requires `NODE_ENV=development`, which can seed test accounts at startup. Both migrations and seeding can write to the database. Run rehearsals only on the isolated copy and keep sensitive data out of shared previews.
2. Check that startup completes and `GET /api/health` returns `{"status":"ok"}`. Sign in with authorized staff and patient accounts and confirm representative patient days, medication outcomes and correction history, and recent requests against the snapshot's expected state. Verify that a patient session cannot read the staff roster. For an upgrade rehearsal, repeat those checks with the candidate revision and exercise the changed paths on the copy.
3. For an authorized recovery, stop the active API before pointing its configuration at the verified restored file. Keep the displaced database and any SQLite sidecars together. Restart with the intended settings and repeat the health and application checks before reopening access.
