# Medspread

Medspread is a prototype for planning daily medication schedules and recording dose outcomes. Apart from the [demo clinic](#demo-clinic-on-first-start) that the development API adds to an empty database, catalogs start empty. Clinic settings start at America/Los_Angeles with a medication window of 6:00 AM to 10:00 PM. Change them in Settings as needed. Use fictional records for local testing.

## Local setup

Use Node.js 24.15 or newer in the Node.js 24 line. Run these commands from the workspace root.

```sh
npm ci --strict-peer-deps
npm run dev:api
```

In a second terminal, run `npm run dev:web`, then open http://127.0.0.1:5173. The development frontend proxies `/api` to the loopback API on port 3000. The API applies migrations at startup and writes to `apps/api/medspread.sqlite` by default. Git ignores SQLite database files. Set `MEDSPREAD_DATABASE` to an absolute path to use a separate database. API health is available at http://127.0.0.1:3000/api/health.

To use a different API port, set `MEDSPREAD_API_PORT` to the same port in both terminals before starting `npm run dev:api` and `npm run dev:web`. The API dev launcher also reads the optional `apps/api/.env` file for local Firebase Cloud Messaging settings.

`npm run dev:api` loads `apps/api/development.env` to enable testing mode for fictional data. The API accepts future actual times for administration records and corrections and uses the server clock for the recorded timestamp.

### Demo clinic on first start

When the API starts in testing mode with `NODE_ENV=development` and its database has no patients, it adds the fictional clinic described under **Seed clinic** below before it accepts requests, so both demo sign-in buttons work at once. `npm run dev:api` meets these conditions. Hosted mode, production, and starts without testing mode never seed on their own. If seeding fails, for example because a catalog entry it needs is archived, the API logs a warning and starts without the demo clinic.

Set `MEDSPREAD_SEED_DEMO=0` to start empty (`$env:MEDSPREAD_SEED_DEMO = '0'` in PowerShell). Without it, **Drop database** followed by an API restart seeds the demo clinic again.

### Demo mode

Set `MEDSPREAD_DEMO_MODE=1` (`$env:MEDSPREAD_DEMO_MODE = '1'` in PowerShell) to keep a seeded clinic looking staffed while it runs, or when it starts days later. The automatic run plans the whole day for the patients **Seed clinic** added, and records their due doses as given at their planned time, for today and the previous clinic day, under the fictional name `Demo Recorder (fictional)`. It leaves alone delayed doses, doses with an outcome, days that need review, the late-wake patient on the day the clinic was seeded, and every other patient. The mode is off unless set, and the API refuses to start with it outside local testing mode.

The API development launcher reloads on TypeScript changes in `apps/api/src` and `packages/contracts/src`.

To turn the mode off, set `MEDSPREAD_ALLOW_FUTURE_ADMINISTRATIONS=0` in the shell before running `npm run dev:api` (`$env:MEDSPREAD_ALLOW_FUTURE_ADMINISTRATIONS = '0'` in PowerShell), then reload the web app. Shell values override the development file. Other API starts default to strict validation unless explicitly started with `MEDSPREAD_ALLOW_FUTURE_ADMINISTRATIONS=1`. The API refuses to start when `NODE_ENV=production` and the flag is `1`.

In the development web app, **Settings → Debug** is available when testing mode is active and the API runs with `NODE_ENV=development`. The development launcher sets both. **Seed clinic** populates a full fictional residential clinic dataset for the current clinic date: 13 named staff members across all six job titles (including `Demo Staff`, `demo` / `demo`), 13 catalog medications (including allowed windows, fixed times, interval bounds, and pairwise separation rules), 10 recurring meal and group templates, 5 custom scheduled events (weekly with an occurrence exception, monthly, and patient-specific one-offs), 13 active patients (including `Demo Patient`, `demo.patient` / `demo`, with a full multi-day regimen, events, attendance, and active requests) plus 1 discharged archived patient, multi-day plans across yesterday, today, and tomorrow (covering approved schedules, recorded and corrected administrations, an overnight handoff crossing midnight, a schedule conflict needing review, a late-wake adjustment candidate, a pinned dose, a pending baseline refresh, and an intake draft whose doses can't fit until staff lower a count), group attendance records, and staff messages, meal replacement requests, and batched visitation requests across all statuses. Today's doses that are already due are recorded as given, apart from one missed, one refused and one delayed dose and those of the late-wake and schedule-conflict patients, and nothing is recorded ahead of its time. On the **Sign in** screen, visitors can use **Login as Demo Staff** (`demo` / `demo`) or **Login as Demo Patient** (`demo.patient` / `demo`) to try either side of the seeded clinic. Repeating **Seed clinic** preserves existing edits.

Under **Catalog and staff**, **Seed medications**, **Seed events**, and **Seed staff** populate only the corresponding catalog or clinic staff entries while preserving existing records and edits.

**Drop database** asks for confirmation before permanently erasing all records, restoring the default clinic settings and startup test staff accounts, and signing everyone out.

## Production web hosting

Serve the built web app with an SPA fallback to `index.html` for direct navigation and refreshes on routes such as `/patients/<patientId>/schedule?date=2026-11-24`. Serve existing static files normally and route `/api` requests to the API before applying the fallback.

### Install from Chrome on Android

Open your Medspread site's HTTPS URL in Chrome on Android. From the Chrome menu, choose **Add to Home screen → Install** or **Install app**, then confirm. Open Medspread from its launcher icon to use it in its own window. It still needs a connection to your Medspread server.

## Database recovery

Before starting a new API revision against an existing SQLite database, take a verified backup. See [Database backup and recovery](docs/recovery.md) for migration and restore steps.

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

To enable Android push notifications, place your Firebase client configuration for `com.octadecimal.medspread` at `android/app/google-services.json` (Git-ignored; Android builds succeed without it when push is unconfigured). On the API host, enable Firebase Cloud Messaging for the same project and configure Application Default Credentials for an identity allowed to send FCM messages. For a local service account, set `GOOGLE_APPLICATION_CREDENTIALS` to the file's absolute path outside the repository. `npm run dev:api` also reads these settings from the optional, Git-ignored `apps/api/.env`. Setting `GOOGLE_APPLICATION_CREDENTIALS` enables delivery automatically. With managed identity or another Application Default Credentials source, set `MEDSPREAD_FCM_ENABLED=1`. Set it to `0` to turn delivery off.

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

Sign in as staff on a local debug server. In **Settings → Test push notifications**, choose **New request for staff** or **Request update for patient**, select the recipient, preview, then send. The device count shows how many installations are registered to that account. Provider acceptance confirms FCM accepted the request. Check the device to confirm it displayed the test.

For a real request test, send a request to the enrolled staff member from an enrolled patient account. The assigned staff member should receive a system notification with the sender’s name and a short message preview. It opens **Requests** when tapped. The preview can appear on the lock screen depending on device settings. Set the request to **In progress** or **Completed** and verify that the patient gets a generic update that opens their **Requests**. Visitor decisions also notify the patient. Unassigned meal and visitor requests do not alert staff.

### Configure an Android server origin

Set `MEDSPREAD_ANDROID_ORIGIN` to the exact HTTPS origin of your test server before running `npm run android:sync` and assembling the debug APK. The configured app starts in **Cloud** on first launch and remembers your server choice. To use the worktree API over USB, choose **Local (USB)** on the sign-in or connection error screen, set up `adb reverse` as above, and sign in separately. Switching to **Local (USB)** revokes the Cloud installation token before switching. Clear `MEDSPREAD_ANDROID_ORIGIN` and sync again for a local-only build with push support.

The remote HTTPS API mode uses `NODE_ENV=development`, `MEDSPREAD_HOSTED_DEV_ORIGIN` set to the same exact HTTPS origin without a trailing slash, and `MEDSPREAD_HOSTED_DEV_PASSWORD_FILE` pointing to the shared test password file. An optional `MEDSPREAD_HOSTED_DEV_ADMIN_PASSWORD_FILE` configures a distinct admin password. That admin can use debug tools when `MEDSPREAD_HOSTED_DEBUG=1`. The operator provides HTTPS termination and serves the web app and proxied `/api` on the same origin. Use fictional data only and keep password files outside Git.

A release build uses its configured HTTPS origin and requires a server that supports production sign-in and authenticated writes.

## Prototype sign-in

Open the local development app, select a named staff account such as **[Doctor] Test Doctor** (or any seeded clinic staff member), and choose **Sign in**. Every staff account can manage patients, medications, events, and settings. The **medspread** logo opens **Today**, which shows the clinic overview and a summary of requests assigned to the signed-in staff member. **Requests** opens that member’s inbox. To test the patient view, create a fictional patient through **Patients → Add patient** and set their password, or sign in as any patient seeded by **Settings → Debug → Seed clinic**. The suggested username uses the lowercase first name and last initial, and the app adds a number if it is already taken. You can also enter a custom username. Sign out, select the patient, and enter the password you set. The app uses the development password `test` automatically for staff and patients without a saved password. Use **Settings → Change password** to set a new password. The account picker will ask for that password at the next sign-in. Use fictional data in the development app.

The username stays with the record when staff change the patient's name. **My Day** shows the patient's schedule for today in the clinic timezone. Items appear in scheduled order. For an unscheduled medication, the list uses the time it was given. Items with neither time appear last. While staff review a change to the day, My Day keeps events and recorded doses and replaces planned medication times with a note that staff are updating them. Staff generate the schedule and record dose outcomes in the back office.

The development API seeds Test Doctor, Test Nurse, Test Tech, Test Therapist, Test Kitchen, and Test Case Manager before sign-in. Staff can also run **Settings → Debug → Seed staff**. That action preserves existing accounts and is safe to repeat. In **Settings → Staff directory**, choose Doctor, Nurse, Tech, Therapist, Kitchen, or Case Manager when adding a staff member.

## Daily workflow

1. Add fictional medications in Medications and event templates in Events. To change the clinic timezone or medication window, open Settings. Type the hour, press Tab to enter the minutes, then press Tab and choose AM or PM. A timezone change rebuilds current schedules that nobody has used: ones made automatically, or not yet generated, with no staff change, dose outcome, group attendance, or dose from another day received on their date. A day that needs review, has a window, medication or event changed for that day only, or has a pinned dose doesn't qualify, and neither does an approved day with no record of automatic generation. They return to not generated, and the automatic run plans them again in the new timezone. A date that has already passed in the new timezone stays as it is. If any other active patient's plan is for today or later in either timezone, nothing changes and Settings says how many patients have one. Equivalent timezone names are accepted. If someone else saves a settings or catalog edit while your form is open, your draft stays visible. Choose **Discard draft and reload** to review the saved values before editing again.
2. In Patients, add a patient, select a date, and create a patient day when you need one ahead of time. Today's days appear on their own. Use the Medications and Events tabs to assign items. Open the patient Settings tab to change the daily window or patient defaults. When saving a day edit, choose the selected date only or **Also use for future days**. Review and refresh an existing day explicitly when its baseline changes.
3. Shortly after clinic midnight, the API generates today's schedule for every active patient, including patients with no medications, so staff don't create or generate it each morning. It checks at startup and every minute. A schedule first made after the medication window opens covers the whole day for a patient who had a generated schedule the day before, so their morning doses wait for staff to record. Otherwise, such as for a new admission, it starts from the current time, and that start applies to later updates. A patient with no schedule the day before is planned 10 minutes after the last change to their day or ongoing settings, so finish entering medications first. A restart starts that wait again. A draft you prepared keeps its edits and pinned times, and is generated 10 minutes after your last change. A day with no schedule offers **Generate schedule**, for other dates and for a day listed as needing attention, such as one with a recorded outcome, changed ongoing settings, or doses that don't fit. For today it plans from the current time once the medication window has opened, and otherwise it plans the whole day. To choose another start, such as when doses were given on paper, open **Try a change**, select **Plan from a chosen time**, preview, and choose **Save changes**. A day with a schedule offers **Plan again**, which plans the remaining doses from a chosen time and saves straight away when every dose fits, and **Try a change**, which compares the result before anything is saved. A complete schedule is saved directly to the **Daily timeline**. After generation, saving timing changes such as a pin, an event time, or a medication window automatically updates the outstanding doses. Changes to planned times appear in a brief message. If the update fails, the edit and existing slots stay saved. Review the affected doses, then use the recovery button shown, such as **Retry schedule update**, or **Plan again**. Each day is planned independently, including past dates, using its medication window and any saved resume time. The scheduler favors even gaps between outstanding doses, measured in elapsed time. It favors the available endpoints for multiple doses and uses the latest actual time to anchor the first gap when a dose has already been given. Events block administration slots. The result indicates whether optimality was proven. If the search stops without a complete schedule or proof of infeasibility, the result reports that limit.

   For a late wake, choose **Plan again** and enter the clinic time to resume. The dialog suggests the current clinic time for today and the usual window start for other dates. A later saved resume time takes precedence, and choosing the time the window opens plans the whole day again and drops it. The suggested time rounds up to a minute. Remaining doses use half-hour slots through the usual end of day.
4. On the **Daily timeline**, record **Given**, **Missed**, or **Refused** directly. To record **Delayed**, open **View record**, choose **Record outcome**, then select **Delayed**. For **Given**, enter the actual administration time for the selected patient day. On a generated day, recording a same-day Given time or correcting it automatically replans pending and delayed doses of that medication and medications connected by separation rules. Independent medications keep their planned times and outcomes. The update runs from the latest actual time among the linked medications, honoring any saved resume time and the usual end of day. If the remaining doses cannot fit, the outcome stays recorded and the planned times stay as saved. Corrections to existing cross-date outcomes retain a date and time field. Notes are optional. Open **View record** for history and to correct the latest outcome while retaining the original entry.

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

Before pushing implementation changes, run the fast checks from the workspace root.

```sh
npm run lint
npm run typecheck
npm run test:api
npm run test:web
npm run build
```

For runtime changes, also run the API smoke tests. For browser changes, install Chromium once and run only the Playwright specs covering the changed behavior.

```sh
node --test apps/api/test/schedule-runtime-smoke.cjs apps/api/test/dev-watch-smoke.cjs
npx playwright install chromium
npm run test:e2e -- apps/web/e2e/patient-day.spec.ts
```

The last command illustrates how to select a spec. Include the affected accessibility and visual regression specs when changing covered UI. For APK or native integration changes, see [Android development](#android-development).

[GitHub Actions](.github/workflows/ci.yml) runs on pull requests and pushes to `master`. The required aggregate `ci` check covers workflow and whitespace validation, Linux checks, the full Chromium Playwright suite including accessibility and visual regression, Android debug APK assembly, and Windows smoke checks. Run the entire Playwright suite locally with `npm run test:e2e` when debugging a CI failure or when CI is unavailable.

At desktop and phone widths, axe checks sign-in, patient **My Day**, and staff **Today** and **More**. The sign-in and **More** tests compare element geometry and computed styles against baselines in `apps/web/e2e/baselines`.

Review the failure artifacts against the approved mockups at matching widths. For an intentional change, run `npm run test:e2e -- visual-accessibility.spec.ts --update-snapshots`, review the baseline diff, then rerun without `--update-snapshots`. Linux CI is the authority for shared layout baselines. Recheck the updated baselines there after a local refresh.

Playwright manages its own loopback API and web servers with a fresh in-memory SQLite database. The default ports are 17301 and 17302. Set `MEDSPREAD_E2E_API_PORT` and `MEDSPREAD_E2E_WEB_PORT` if those ports are occupied. Failure artifacts are written to `test-results/`.
