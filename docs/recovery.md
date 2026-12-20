# Database backup and recovery

Medspread uses one SQLite database and one API process. Set `MEDSPREAD_DATABASE` to an absolute path. Without it, the API opens `medspread.sqlite` in its working directory, which is `apps/api` when using `npm run dev:api`.

## Before an upgrade

The API applies registered [TypeORM migrations](../apps/api/src/database/data-source.ts) at startup. Schema synchronization is disabled. Start the candidate revision against an isolated copy to test an upgrade. Keep the running revision and a verified pre-upgrade snapshot together so you can recover both application code and data.

Use the SQLite command-line shell and its [online backup](https://www.sqlite.org/backup.html) to capture a consistent snapshot, including committed changes in the WAL. Set the paths below to your actual database and a new backup file in a private directory. Pause writes before the final pre-upgrade snapshot so it covers all changes up to the upgrade.

```powershell
$database = 'C:/medspread-data/medspread.sqlite'
$backup = 'C:/medspread-backups/medspread-before-upgrade.sqlite'
sqlite3 -bail -readonly -cmd '.timeout 10000' $database ".backup '$backup'"
if ($LASTEXITCODE -ne 0) { throw 'SQLite backup failed' }
$check = sqlite3 -bail -readonly $backup 'PRAGMA quick_check;'
if ($LASTEXITCODE -ne 0 -or $check -cne 'ok') { throw "Backup check failed. $check" }
```

Record the application revision, snapshot time, and database path. Keep a protected copy off the machine. Backups contain the same sensitive records as the database.

## Restore and verify

1. Choose the snapshot and matching API revision. A code rollback alone can leave an incompatible migrated database. Use a verified pre-upgrade snapshot to roll back. If writes resumed after the snapshot, determine which later records need recovery before switching.
2. Restore to a fresh path by copying the verified snapshot. Run `PRAGMA integrity_check;` on the copy and expect `ok`. Run `PRAGMA foreign_key_check;` and review any returned rows before proceeding. Keep the original snapshot available for another restore or migration attempt.
3. Start the matching built API in a private environment with `MEDSPREAD_DATABASE` set to the restored copy, a free `MEDSPREAD_API_PORT`, and `MEDSPREAD_FCM_ENABLED=0` for the rehearsal. Use the matching web build and the existing sign-in configuration. Keep copies of sensitive databases out of shared previews.
4. Check that startup completes and `GET /api/health` returns `{"status":"ok"}`. Sign in with authorized staff and patient accounts and confirm representative patient days, medication outcomes and correction history, and recent requests against the snapshot's expected state. For an upgrade rehearsal, repeat those checks with the candidate revision and exercise the changed paths on the copy.
5. For an authorized recovery, stop the active API before pointing its configuration at the verified restored file. Keep the displaced database and any SQLite sidecars together. Restart with the intended settings and repeat the health and application checks before reopening access.
