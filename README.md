# Medspread

Medspread is a prototype for planning daily medication schedules and recording dose outcomes. Catalogs start empty. Clinic settings start at America/Los_Angeles with a medication window of 6:00 AM to 10:00 PM. Change them in Settings as needed. Use fictional records for local testing.

## Local setup

Use Node.js 24.15 or newer in the Node.js 24 line. Run these commands from the workspace root.

```sh
npm ci --strict-peer-deps
npm run dev:api
```

In a second terminal, run `npm run dev:web`, then open http://127.0.0.1:5173. The development frontend proxies `/api` to the loopback API on port 3000. The API applies migrations at startup and writes to `apps/api/medspread.sqlite` by default. Git ignores SQLite database files. Set `MEDSPREAD_DATABASE` to an absolute path to use a separate database. API health is available at http://127.0.0.1:3000/api/health.

To use a different API port, set `MEDSPREAD_API_PORT` to the same port in both terminals before starting `npm run dev:api` and `npm run dev:web`. The API dev launcher also reads the optional `apps/api/.env` file for local Firebase Cloud Messaging settings.

`npm run dev:api` loads `apps/api/development.env` to enable testing mode for fictional data. The API accepts future actual times for administration records and corrections and uses the server clock for the recorded timestamp.

The API development launcher reloads on TypeScript changes in `apps/api/src` and `packages/contracts/src`.

To turn the mode off, set `MEDSPREAD_ALLOW_FUTURE_ADMINISTRATIONS=0` in the shell before running `npm run dev:api` (`$env:MEDSPREAD_ALLOW_FUTURE_ADMINISTRATIONS = '0'` in PowerShell), then reload the web app. Shell values override the development file. Other API starts default to strict validation unless explicitly started with `MEDSPREAD_ALLOW_FUTURE_ADMINISTRATIONS=1`. The API refuses to start when `NODE_ENV=production` and the flag is `1`.

In the development web app, **Settings → Debug** is available when testing mode is active and the API runs with `NODE_ENV=development`. The development launcher sets both. **Seed medications** and **Seed events** add missing sample catalog entries and preserve existing entries and edits. **Seed patient** uses the clinic timezone to create fictional John Doe and today’s draft with four medications and all active event catalog entries as recurring defaults. It adds missing events to an existing seeded patient and preserves edits and removals. Refresh an existing day to apply the new defaults.

Under **Patient seeds**, choose **Seed Dylan Heyes** to create that patient and today’s draft in the clinic timezone. The fixture includes Hydroxyzine, Muscle Relaxer, and Naltrexone, a 06:00–23:00 medication window, and eight recurring events. New group templates run Monday through Friday. The three meals stay daily, including Dinner at 16:30. It works in a fresh development database and adds missing catalog entries. Repeating the seed preserves edits. If an active patient named Dylan Heyes already exists, the seed leaves that record alone.

Choose **Seed Austin, Rob, and Chad** to create all three patients and their drafts for today. Austin gets four daily doses each of Hydroxyzine and Muscle Relaxer and two doses of Mediprol, with 08:00–10:00 and 20:00–22:00 windows. Rob gets one dose of Lucinipro with a 06:00–08:00 window. Austin and Rob have a 06:00–22:00 medication window. All three get the same recurring events as Dylan. Chad also uses Dylan's regimen and medication window. Sign in as `austin`, `rob`, or `chad` with password `test`. If a username is taken, the new account receives a numeric suffix. Repeating the seed adds missing event assignments to existing fixtures while preserving edits and removals. Existing drafts show the changes for review through Refresh. Published and historical day snapshots stay unchanged.

**Drop database** asks for confirmation before permanently erasing all records, restoring the default clinic settings and test staff accounts, and signing everyone out.

## Production web hosting

Serve the built web app with an SPA fallback to `index.html` for direct navigation and refreshes on routes such as `/patients/<patientId>/schedule?date=2026-11-24`. Serve existing static files normally and route `/api` requests to the API before applying the fallback.

## Public hosted development sandbox

Use fictional data only. The site is reachable from any device over public HTTPS. Staff and existing patients without a saved password use the shared sandbox password stored on the API host. Share it only with testers. Patients created through **Add patient** sign in with their saved username and the password staff set during creation. Future administration times, debug tools, and FCM delivery are disabled by default.

### Prepare the VM

1. Use an Ubuntu 24.04 x86-64 Compute Engine `e2-micro` in Oregon (`us-west1`) with a standard persistent boot disk. Assign it a regional static public IPv4 address, or promote its existing external IPv4 address. Use `medspread.<dashed-ip>.sslip.io` as the public hostname. For example, use `medspread.203-0-113-10.sslip.io` for `203.0.113.10`. Verify the hostname resolves to the VM's public IPv4 address. [Static external IP addresses](https://docs.cloud.google.com/vpc/docs/reserve-static-external-ip-address) · [sslip.io](https://sslip.io/) · [Network pricing](https://cloud.google.com/vpc/network-pricing)
2. Target the VM with a public ingress rule that allows TCP 80 and 443 for Caddy. Allow TCP 22 from `35.235.240.0/20` only and grant IAP and SSH access to administrators. Ensure broader VPC rules, including default SSH rules, do not apply. The API listens on `127.0.0.1:3000`. Connect with `gcloud compute ssh VM_NAME --zone=ZONE --tunnel-through-iap`. [IAP setup](https://docs.cloud.google.com/iap/docs/using-tcp-forwarding) · [Caddy automatic HTTPS](https://caddyserver.com/docs/automatic-https)
3. On the VM, install curl, SQLite, Caddy, and the tools to build the SQLite native dependency if needed. Mask Caddy before installing its package so the default configuration never starts. Install an official Linux x64 Node.js 24.15 or newer 24.x distribution, verify its published checksum, and put its `node` and `npm` on `PATH` with `/usr/local/bin/node` available to systemd. [Node.js downloads](https://nodejs.org/en/download)

```sh
sudo apt-get update
sudo systemctl mask caddy.service
sudo apt-get install -y curl sqlite3 caddy build-essential python3
node --version
/usr/local/bin/node --version
```

### Upload a revision

On your workstation, check out the commit you want to deploy and upload its source archive over IAP. This keeps private repository credentials on your workstation. The following commands use PowerShell.

```powershell
$revision = git rev-parse HEAD
$archive = "medspread-$revision.tar.gz"
$archivePath = Join-Path $env:TEMP $archive
git archive --format=tar.gz --output=$archivePath $revision
Push-Location $env:TEMP
try { gcloud compute scp $archive VM_NAME:./ --zone=ZONE --tunnel-through-iap } finally { Pop-Location }
$revision
```

On the VM, set `revision` to the commit printed above and set `public_host` to the VM's public DNS hostname. For initial setup, install the system files and use `sudoedit` to put a strong password of at least 8 characters on a single line in `/etc/medspread/hosted-dev.password`. Keep this file outside the release tree and source archive.

```sh
revision=COMMIT_SHA
public_host=medspread.203-0-113-10.sslip.io
archive="$HOME/medspread-$revision.tar.gz"
configs=$(mktemp -d)
tar -xzf "$archive" -C "$configs" deploy/hosted-dev
id medspread >/dev/null 2>&1 || sudo useradd --system --user-group --shell /usr/sbin/nologin medspread
sudo install -d -m 0755 /opt/medspread/releases /etc/medspread /etc/systemd/system/caddy.service.d
sudo test -e /etc/medspread/hosted-dev.password \
  || sudo install -o root -g medspread -m 0640 /dev/null /etc/medspread/hosted-dev.password
sudoedit /etc/medspread/hosted-dev.password
printf '%s\n' "MEDSPREAD_HOSTED_DEV_ORIGIN=https://$public_host" \
  'MEDSPREAD_HOSTED_DEV_PASSWORD_FILE=/etc/medspread/hosted-dev.password' \
  | sudo tee /etc/medspread/hosted-dev.env >/dev/null
printf 'MEDSPREAD_PUBLIC_HOST=%s\n' "$public_host" | sudo tee /etc/medspread/caddy.env >/dev/null
sudo install -m 0644 "$configs/deploy/hosted-dev/medspread.service" /etc/systemd/system/medspread.service
sudo install -m 0644 "$configs/deploy/hosted-dev/caddy-hosted-dev.conf" /etc/systemd/system/caddy.service.d/hosted-dev.conf
sudo install -m 0644 "$configs/deploy/hosted-dev/Caddyfile" /etc/caddy/Caddyfile
sudo env MEDSPREAD_PUBLIC_HOST="$public_host" caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
sudo systemctl unmask caddy.service
sudo systemctl daemon-reload
```

### Bootstrap or deploy manually

Build as your SSH user from the uploaded archive. The installed release contains the built web and API plus their workspace dependencies. A build failure leaves the active release and its SQLite data intact. If an on-VM build runs out of memory, add swap or run the build on another Linux x64 system using the same Node.js release and transfer the completed tree, including `node_modules`.

```bash
(
  set -eu
  umask 022
  archive="$HOME/medspread-$revision.tar.gz"
  release="/opt/medspread/releases/$revision"
  if ! sudo test -d "$release"; then
    build=$(sudo mktemp -d /opt/medspread/releases/.build.XXXXXXXX)
    trap 'sudo rm -rf -- "$build"' EXIT
    sudo chown "$(id -u)" "$build"
    tar -xzf "$archive" -C "$build"
    (cd "$build" && npm ci --strict-peer-deps && npm run build)
    test -f "$build/apps/api/dist/main.js"
    test -f "$build/apps/web/dist/index.html"
    chmod 0755 "$build"
    sudo chown -R root:root "$build"
    sudo mv -T "$build" "$release"
  fi
  sudo ln -sfn "$release" /opt/medspread/.next
  sudo mv -Tf /opt/medspread/.next /opt/medspread/current
  sudo systemctl enable medspread.service
  sudo systemctl restart medspread.service
  curl --fail --show-error --retry 10 --retry-connrefused --retry-delay 1 http://127.0.0.1:3000/api/health
  sudo systemctl enable --now caddy.service
)
```

On initial setup, allow time for Caddy to obtain the publicly trusted certificate. Check that TCP 3000 listens only on `127.0.0.1` and that Caddy is listening on TCP 80 and 443.

```sh
sudo ss -ltnp
```

From a desktop or phone, open `https://<public-host>` and check that `/api/health` returns `{"status":"ok"}`. Verify that HTTP redirects to HTTPS. Sign in with `test.doctor` and the sandbox password, create a fictional patient with a password, and refresh a patient schedule URL to check the SPA fallback. In a separate browser session, type the patient's saved username and password to verify that **My Day** opens. In two signed-in browser windows, open **Requests**, then create or update a fictional patient request and verify the staff list updates without a reload.

To enable the optional `admin` staff account, create `/etc/medspread/hosted-dev-admin.password` owned by `root:medspread` with mode `0640`. Use `sudoedit` to enter a single-line password of 8 to 1024 characters that differs from the shared sandbox password. Add `MEDSPREAD_HOSTED_DEV_ADMIN_PASSWORD_FILE=/etc/medspread/hosted-dev-admin.password` to `/etc/medspread/hosted-dev.env`, then run `sudo systemctl restart medspread.service`. The API creates the `admin` account at startup. Sign in with `admin` and the password from that file.

In **Settings → Change password**, staff and patients can replace their password. Admin can also use **Reset an account password** for any active staff or patient account. Saved passwords take precedence over the configured sandbox and admin passwords and survive restarts. Changing your password keeps your current session signed in and signs out your other sessions. An admin reset signs out all sessions for the selected account.

For temporary database testing, add `MEDSPREAD_HOSTED_DEBUG=1` to the existing `/etc/medspread/hosted-dev.env` and run `sudo systemctl restart medspread.service`. The hosted origin and separate admin password above must be configured. Sign in as `admin` to access **Settings → Debug**; other accounts cannot use these controls. Seed only fictional data. **Drop database** deletes all sandbox data, including saved passwords, and signs everyone out. Sign back in as `admin` with the password in the configured file. Future administration times remain disabled. The separate **Test push notifications** card is available to the hosted admin with or without database debug tools. Remove the setting (or set it to `0`) and restart the service when finished.

For an update, back up the database first, upload the new commit, then set `revision` on the VM and repeat the deploy block and smoke checks. If an installed config changes, extract and reinstall it using the initial setup's `tar` and `install` commands, validate any Caddyfile change, run `sudo systemctl daemon-reload`, and restart the affected service. Inspect startup and certificate errors with `sudo journalctl -u medspread.service -u caddy.service -n 60`. To switch to a previous release, point `.next` at its release directory, move it over `current` as above, and restart the API. A release from before patient passwords were supported ignores their password hashes in a newer database. A release from before password changes were supported ignores individual staff and admin passwords in a newer database and falls back to the configured sandbox or admin password. A release from before scheduled events and event weekdays were supported cannot preserve those features. Restore a compatible pre-upgrade database snapshot when returning to that release, or roll forward with a release that supports the database’s passwords and features. Remove old release directories and uploaded archives you no longer need to manage disk space.

The API applies migrations at startup. Its SQLite file lives outside the release tree. Use SQLite's online backup so committed changes in the WAL are included, then store a copy off the VM before replacing the boot disk or removing the VM.

```sh
backup=$(mktemp --suffix=.sqlite "$HOME/medspread-$(date -u +%Y%m%dT%H%M%SZ)-XXXXXX")
sudo sqlite3 /var/lib/medspread/medspread.sqlite ".backup '$backup'"
sqlite3 "$backup" 'PRAGMA quick_check;'
```

### Deploy automatically after CI

After the manual bootstrap, the **Deploy hosted development** workflow deploys the current `master` commit once its push CI succeeds. It builds and checks the Linux x64 release on GitHub's Ubuntu runner. It transfers the archive over IAP, makes and validates an online SQLite backup on the VM, then switches `/opt/medspread/current` and restarts the API. The workflow checks the public API and compares the served HTTPS page with the built client. Superseded commits are skipped.

Set these repository variables under **Settings → Secrets and variables → Actions → Variables**.

| Variable | Value |
| --- | --- |
| `MEDSPREAD_GCP_PROJECT` | Compute Engine project ID |
| `MEDSPREAD_GCP_ZONE` | VM zone, such as `us-west1-b` |
| `MEDSPREAD_GCP_VM` | VM instance name |
| `MEDSPREAD_GCP_WIF_PROVIDER` | `projects/PROJECT_NUMBER/locations/global/workloadIdentityPools/POOL/providers/PROVIDER` |
| `MEDSPREAD_GCP_DEPLOY_SERVICE_ACCOUNT` | Dedicated deployment service account email |
| `MEDSPREAD_PUBLIC_HOST` | Existing Caddy hostname without a protocol or path |

Create a Google Cloud Workload Identity Federation pool and OIDC provider with issuer `https://token.actions.githubusercontent.com`. Map `google.subject=assertion.sub` and `attribute.repository_id=assertion.repository_id`. Grant the pool's `principalSet://iam.googleapis.com/projects/PROJECT_NUMBER/locations/global/workloadIdentityPools/POOL/attribute.repository_id/1471250714` the `roles/iam.workloadIdentityUser` role on the deployment service account. For this repository, set the provider's attribute condition to the following. Update the IDs and workflow ref if you configure a different repository.

```text
assertion.repository_id == '1471250714' &&
assertion.repository_owner_id == '172932' &&
assertion.ref == 'refs/heads/master' &&
assertion.event_name == 'workflow_run' &&
assertion.workflow_ref == 'octadecimal/medspread/.github/workflows/deploy-hosted-dev.yml@refs/heads/master'
```

Enable the IAM, Security Token Service, Service Account Credentials, Compute Engine, and IAP APIs as needed. Give the deployment service account `roles/iap.tunnelResourceAccessor` scoped to this VM and port 22. Use custom roles to grant `compute.projects.get`, `compute.instances.list`, and `compute.zoneOperations.get` on the project and `compute.instances.get` and `compute.instances.setMetadata` on this instance. Keep project-wide SSH keys blocked on the VM and retain its existing administrator access. The workflow uses `medspread-deploy` with a temporary instance SSH key that expires after ten minutes. That Linux account needs noninteractive root access on this VM to install releases, snapshot the database, and restart the API. Treat the deployment service account and changes to the deployment workflow as privileged access. [Configure Workload Identity Federation](https://docs.cloud.google.com/iam/docs/workload-identity-federation-with-deployment-pipelines) · [IAP roles and permissions](https://docs.cloud.google.com/iap/docs/using-tcp-forwarding) · [Manage SSH keys using metadata](https://docs.cloud.google.com/compute/docs/connect/add-ssh-keys)

The VM must already have working `medspread.service` and Caddy, a populated release tree, and its sandbox password and configuration files from the manual setup. Continue installing service and Caddy configuration changes through the VM setup procedure. Release backups are root-only in `/opt/medspread/.github-actions-backups/`, with the latest pre-switch snapshot and one older snapshot. Copy any snapshot you need long-term off the VM. Automation retains the active release and the prior release pointed to by `/opt/medspread/.github-actions-previous` and prunes older directories it created.

If local API startup fails after a switch, the deployment fails and tries to restart the prior release with the existing database. A retry of that release keeps its original pre-migration backup. Inspect the workflow and service logs, and check migration compatibility before restoring a database or manually rolling back after a public HTTPS check fails. Rerun the deployment for the current `master` after fixing a transient failure. Rerun all jobs if its one-day build artifact has expired.

## Android development

Install [Android Studio](https://developer.android.com/studio), JDK 21, and Android SDK Platform 36 with SDK Build-Tools. Use JDK 21 as the Gradle JDK in Android Studio and set `JAVA_HOME` to it for command-line builds. Set `ANDROID_HOME` to your Android SDK directory.

From the repository root, build and sync the web app, then assemble a debug APK in PowerShell.

```powershell
npm ci --strict-peer-deps
npm run android:sync
cd android
.\gradlew.bat assembleDebug
```

On macOS or Linux, use `./gradlew assembleDebug`. The APK is at `android/app/build/outputs/apk/debug/app-debug.apk`. To run the app from Android Studio, open the `android` project and select an emulator or USB-debugging device. Run `npm run android:sync` from the repository root after changing the web app and before rebuilding the APK.

### Connect a debug APK over USB

From the repository root, start `npm run dev:api` with a fictional test database. Then connect a device with USB debugging enabled or start an Android emulator, and run the Android SDK's `adb` commands from another terminal.

```sh
adb reverse tcp:18080 tcp:3000
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
```

If your API listens on a different port, change the second port in `adb reverse`. Open **Medspread** on the device and follow the prototype sign-in steps below. The APK contains the web app, and its `/api` requests reach the same development API as the desktop site. If sign-in stalls after reconnecting the phone, run `adb devices`, restore the forwarding rule, and retry sign-in. For a desktop session served on port 4455, use `adb reverse tcp:18080 tcp:4455` to share its API. Use `adb reverse --remove tcp:18080` to remove it.

### Test push notifications

The Android build includes the project's public Firebase client configuration in `android/app/google-services.json`. If you use your own Firebase project, replace that file with the client configuration for `com.octadecimal.medspread`. On the API host, enable Firebase Cloud Messaging for the same project and configure Application Default Credentials for an identity allowed to send FCM messages. For a local service account, set `GOOGLE_APPLICATION_CREDENTIALS` to the file's absolute path outside the repository. `npm run dev:api` also reads these settings from the optional, Git-ignored `apps/api/.env`. Setting `GOOGLE_APPLICATION_CREDENTIALS` enables delivery automatically. With managed identity or another Application Default Credentials source, set `MEDSPREAD_FCM_ENABLED=1`. Set it to `0` to turn delivery off. For the hosted sandbox, set `MEDSPREAD_FCM_ENABLED=1` in `/etc/medspread/hosted-dev.env` alongside the matching project credentials, then restart `medspread.service`.

Sign in on Android and allow notifications when prompted. Medspread requests permission automatically once and registers the device when permission is granted. If you decline, use **Enable notifications on this device** in Medspread **Settings** to retry or grant permission in Android settings. All three reminder options start enabled for patients without saved preferences. Patients can change them individually in **Settings** on the web or Android. Under **Medication Reminders**, **Scheduled doses** sends a reminder 10 minutes before each dose and a medication-ready notification at the scheduled time. Medication-ready notifications expire after two minutes or when the medication window closes, whichever comes first. **Window closing** sends a reminder 15 minutes before the medication window closes. Under **Group Reminders**, **Upcoming groups** sends a reminder 10 minutes before each group starts. Tapping a dose or group reminder opens My Day and highlights the matching item in the current schedule. If the item moved, the row shows its current scheduled time and the time from the reminder. Window-closing reminders, reminder test notifications, and reminders without a current match open My Day.

For desktop and mobile browsers, register a Firebase web app in the same project and generate a Web Push certificate key pair. Set these public values on the API host from the Firebase web app and Web Push settings:

| Environment variable | Firebase value |
| --- | --- |
| `MEDSPREAD_FCM_WEB_API_KEY` | `apiKey` |
| `MEDSPREAD_FCM_WEB_APP_ID` | `appId` |
| `MEDSPREAD_FCM_WEB_PROJECT_ID` | `projectId` |
| `MEDSPREAD_FCM_WEB_MESSAGING_SENDER_ID` | `messagingSenderId` |
| `MEDSPREAD_FCM_WEB_VAPID_KEY` | Public Web Push certificate key |

Use HTTPS or localhost in a browser with Web Push support. On iPhone and iPad, add Medspread to the Home Screen and open it from there on iOS or iPadOS 16.4 or later. Open **Settings → Push notifications**, choose **Enable notifications on this device**, and grant permission. Enable each staff or patient account you want to test on its own device or browser profile.

Sign in separately as the hosted admin or as staff on a local debug server. In **Settings → Test push notifications**, choose **New request for staff** or **Request update for patient**, select the recipient, preview, then send. The device count shows how many installations are registered to that account. Provider acceptance confirms FCM accepted the request. Check the device to confirm it displayed the test.

For a real request test, send a request to the enrolled staff member from an enrolled patient account. The assigned staff member should receive a system notification with the sender’s name and a short message preview. It opens **Requests** when tapped. The preview can appear on the lock screen depending on device settings. Set the request to **In progress** or **Completed** and verify that the patient gets a generic update that opens their **Requests**. Visitor decisions also notify the patient. Unassigned meal and visitor requests do not alert staff.

### Configure a hosted Android build

Set `MEDSPREAD_ANDROID_ORIGIN` to the sandbox's exact public HTTPS origin, then run `npm run android:sync` and assemble and install a debug APK as above. For example, in PowerShell set `$env:MEDSPREAD_ANDROID_ORIGIN = 'https://medspread.203-0-113-10.sslip.io'` before syncing. Use the full DNS hostname and default HTTPS port.

The configured debug APK starts in **Cloud** on first launch and remembers your server choice. Sign in with `test.doctor` and the sandbox password, then check that the fictional patient created on the desktop appears on the phone. Sign out and use the patient's saved username and password to open **My Day**. To switch servers, choose **Local (USB)** on the sign-in or connection error screen and sign in separately. Push notifications are available in **Cloud** mode. Switching to **Local (USB)** revokes the Cloud installation token before switching. Clear `MEDSPREAD_ANDROID_ORIGIN` and sync again for a local-only build with push support.

For **Local** on the switchable APK, connect the phone over USB and run `adb reverse tcp:18080 tcp:3000` to reach the development API. Use `adb reverse tcp:18080 tcp:4455` to share the API of a desktop session served on port 4455. Remove the forwarding rule with `adb reverse --remove tcp:18080`.

A release build uses its configured HTTPS origin and requires a server that supports production sign-in and authenticated writes. The hosted development sandbox is intended for the debug APK.

## Prototype sign-in

Open the local development app, select a named staff account such as **[Doctor] Test Doctor**, and choose **Sign in**. Every staff account can manage patients, medications, events, and settings. The **medspread** logo opens **Today**, which shows the clinic overview and a summary of requests assigned to the signed-in staff member. **Requests** opens that member’s inbox. To test the patient view, create a fictional patient through **Patients → Add patient** and set their password. The suggested username uses the lowercase first name and last initial, and the app adds a number if it is already taken. You can also enter a custom username. Sign out, select the patient, and enter the password you set. The app uses the development password `test` automatically for staff and patients without a saved password. Use **Settings → Change password** to set a new password. The account picker will ask for that password at the next sign-in. For seeded Austin, Rob, and Chad accounts, enter `test` in the sign-in form. Use fictional data in the development app.

The username stays with the record when staff change the patient's name. **My Day** shows the patient's schedule for today in the clinic timezone. Items appear in scheduled order. For an unscheduled medication, the list uses the time it was given. Items with neither time appear last. Staff generate the schedule and record dose outcomes in the back office.

The development API seeds Test Doctor, Test Nurse, Test Tech, Test Therapist, Test Kitchen, and Test Case Manager before sign-in. Staff can also run **Settings → Debug → Seed staff**. That action preserves existing accounts and is safe to repeat. In **Settings → Staff directory**, choose Doctor, Nurse, Tech, Therapist, Kitchen, or Case Manager when adding a staff member.

## Daily workflow

1. Add fictional medications in Medications and event templates in Events. To change the clinic timezone or medication window, open Settings. Type the hour, press Tab to enter the minutes, then press Tab and choose AM or PM. A timezone change must wait until existing active-patient plans are in the past in both timezones. Equivalent timezone names are accepted. If someone else saves a settings or catalog edit while your form is open, your draft stays visible. Choose **Discard draft and reload** to review the saved values before editing again.
2. In Patients, add a patient, select a date, and create a patient day. Use the Medications and Events tabs to assign items. Open the patient Settings tab to change the daily window or patient defaults. When saving a day edit, choose the selected date only or **Also use for future days**. Review and refresh an existing day explicitly when its baseline changes.
3. Select **Generate schedule** the first time for each patient day. A complete schedule is saved directly to the timeline and dose checklist. After generation, saving timing changes such as a pin, an event time, or a medication window automatically updates the outstanding doses. Changes to planned times appear in a brief message. If the update fails, the edit and existing slots stay saved. Review the affected doses, then use **Retry schedule update** or return to **Generate schedule** for manual recovery. Each day is planned independently, including past dates, using its medication window and any saved resume time. The scheduler favors even gaps between outstanding doses, measured in elapsed time. It favors the available endpoints for multiple doses and uses the latest actual time to anchor the first gap when a dose has already been given. Events block administration slots. The result indicates whether optimality was proven. If the search stops without a complete schedule or proof of infeasibility, the result reports that limit.

   For a late wake, choose **Adjust remaining day** and enter the clinic time to resume. The dialog suggests the current clinic time for today and the usual window start for other dates. A later saved resume time takes precedence. The suggested time rounds up to a minute. Remaining doses use half-hour slots through the usual end of day.
4. In the dose checklist, record **Given**, **Missed**, or **Refused** directly. To record **Delayed**, open **View record**, choose **Record outcome**, then select **Delayed**. For **Given**, enter the actual administration time for the selected patient day. On a generated day, recording a same-day Given time or correcting it automatically replans pending and delayed doses of that medication and medications connected by separation rules. Independent medications keep their planned times and outcomes. The update runs from the latest actual time among the linked medications, honoring any saved resume time and the usual end of day. If the remaining doses cannot fit, the outcome stays recorded and the planned times stay as saved. Corrections to existing cross-date outcomes retain a date and time field. Notes are optional. Open **View record** for history and to correct the latest outcome while retaining the original entry.

### Schedule events

In **Events**, choose **Add event**. Use **Save as a template** for reusable assignments and choose the weekdays when the template repeats. Templates saved without a weekday rule repeat every day. Use **Schedule an event** for a one-time, weekly, or monthly event for one patient, selected patients, or all active patients. Monthly events repeat on the same calendar day and skip months without that day. The all-active audience includes patients added later. You can also start from the patient's **Events** tab to prefill their name and date.

Recurring edits or cancellations can apply to one occurrence or from the selected date forward. Date exceptions still apply when the changed event remains recurring. Existing patient days keep their saved events and reminders until staff use **Review refresh**. Custom events can be edited for just one patient and day from that patient's **Events** tab. Use the date picker to see a scheduled event on an earlier date. When staff create a backdated day, clinic-wide events use the patients who are currently active.

## Version 1 scope

Version 1 is for one clinic and uses SQLite with a single API process. The account picker supports local development. Production sign-in and as-needed (PRN) medications are outside its scope. A future move to PostgreSQL would require driver and configuration changes, reviewed migrations, and a validated data transfer.

## Catalog API

- `/api/medications` and `/api/meetings` list records including archived entries. Use POST to create a record, GET or PUT with its UUID to read or replace it, and DELETE with its UUID to archive it. Archived records stay readable and their UUIDs remain stable.
- `GET /api/clinic-settings` returns the stored timezone and medication window. PUT saves both together.
- Shared request and response types are in `packages/contracts/src/index.ts`. Windows use inclusive, same-day `HH:mm` endpoints. An empty medication-specific window list adds no window restriction. Fixed times must be on the half-hour grid. Pairwise rules point to other catalog medications by UUID and store elapsed minutes.

Catalog values are entered manually.

## Checks

GitHub Actions runs on every pull request and on pushes to `master`. The required `ci` check passes only when workflow and whitespace validation, Linux checks, and Windows smoke checks all succeed. Linux runs lint, type checking, API and web tests, the build, the API runtime smoke test, and Android debug APK assembly. Windows runs a clean strict install, type checking, API tests, the build, and the API runtime smoke test. Run the full local check below, including E2E, before handing off a change.

```sh
npm run lint
npm run typecheck
npm run test:api
npm run test:web
npm run build
node --test apps/api/test/schedule-runtime-smoke.cjs apps/api/test/dev-watch-smoke.cjs
npx playwright install chromium
npm run test:e2e
```

The commands above include the browser-based end-to-end checks; CI does not run them to keep its routine checks shorter. To iterate on just E2E tests, run `npm run test:e2e` after installing Chromium once.

Playwright starts and stops its own loopback API and web servers on ports 17301 and 17302, using a fresh in-memory SQLite database. Set `MEDSPREAD_E2E_API_PORT` and `MEDSPREAD_E2E_WEB_PORT` if those ports are occupied. Screenshots and failure traces are written to `test-results/`.
