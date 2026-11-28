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

**Drop database** asks for confirmation before permanently erasing all records, restoring the default clinic settings and test staff accounts, and signing everyone out.

## Production web hosting

Serve the built web app with an SPA fallback to `index.html` for direct navigation and refreshes on routes such as `/patients/<patientId>/schedule?date=2026-11-24`. Serve existing static files normally and route `/api` requests to the API before applying the fallback.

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
adb reverse tcp:80 tcp:3000
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
```

If your API listens on a different port, change the second port in `adb reverse`. Open **Medspread** on the device and follow the prototype sign-in steps below. The APK contains the web app, and its `/api` requests reach the same development API as the desktop site. If sign-in stalls after reconnecting the phone, run `adb devices`, restore the forwarding rule, and retry sign-in. For a desktop session served on port 4455, use `adb reverse tcp:80 tcp:4455` to share its API. Use `adb reverse --remove tcp:80` to remove it.

### Test native patient reminders

The Android build includes the project's public Firebase client configuration in `android/app/google-services.json`. If you use your own Firebase project, replace that file with the client configuration for `com.octadecimal.medspread`. On the API host, enable Firebase Cloud Messaging for the same project and configure Application Default Credentials for an identity allowed to send FCM messages. For a local service account, set `GOOGLE_APPLICATION_CREDENTIALS` to the file's absolute path outside the repository. `npm run dev:api` also reads these settings from the optional, Git-ignored `apps/api/.env`. Setting `GOOGLE_APPLICATION_CREDENTIALS` enables delivery automatically. With managed identity or another Application Default Credentials source, set `MEDSPREAD_FCM_ENABLED=1`. Set it to `0` to turn delivery off.

Sign in as a fictional patient on Android and allow notifications when prompted. Medspread requests permission automatically once and registers the device when permission is granted. If you decline, use **Enable notifications on this device** in Medspread **Settings** to retry or grant permission in Android settings. All three reminder options start enabled for patients without saved preferences. Patients can change them individually in **Settings** on the web or Android. Under **Medication Reminders**, **Scheduled doses** sends a reminder 10 minutes before each dose and a medication-ready notification at the scheduled time. Medication-ready notifications expire after two minutes or when the medication window closes, whichever comes first. **Window closing** sends a reminder 15 minutes before the medication window closes. Under **Group Reminders**, **Upcoming groups** sends a reminder 10 minutes before each group starts. Tapping a dose or group reminder opens My Day and highlights the matching item in the current schedule. If the item moved, the row shows its current scheduled time and the time from the reminder. Window-closing reminders, test notifications, and reminders without a current match open My Day.

In a separate staff session, open **Settings → Debug**, choose that patient and a notification type, review the sample message, and send the test. The device count indicates how many devices have registered. Provider acceptance means FCM accepted the request. Check the phone to confirm it displayed the notification. Tests use sample times and leave patient records unchanged.

### Configure a hosted Android build

Set `MEDSPREAD_ANDROID_ORIGIN` to the shared API's HTTPS origin, such as `https://clinic.example.com`, then run `npm run android:sync` before building the Android release. Use a DNS hostname and the default HTTPS port. The build requires a configured origin and uses the bundled web app with `/api` served by that host. A functional hosted build needs a server that supports production sign-in and authenticated writes. The prototype currently limits sign-in and writes to local development.

## Prototype sign-in

Open the local development app, select a named staff account such as **[Doctor] Test Doctor**, and choose **Sign in**. Every staff account can manage patients, medications, events, and settings. The **medspread** logo opens **Today**, which shows the clinic overview and a summary of requests assigned to the signed-in staff member. **Requests** opens that member’s inbox. To test the patient view, create a fictional patient (or use **Settings → Debug → Seed patient**), then sign out and select that patient. Each account uses the development password `test` automatically. Anyone with access to the development picker can sign in as any listed account, so use fictional data.

Patient usernames come from their names. Two patients named Jane Smith receive `jane.smith` and `jane.smith2`. The username stays with the record when staff change the patient's name. **My Day** shows the patient's schedule for today in the clinic timezone. Items appear in scheduled order. For an unscheduled medication, the list uses the time it was given. Items with neither time appear last. Staff generate the schedule and record dose outcomes in the back office.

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
