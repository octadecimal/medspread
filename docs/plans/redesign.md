# Medspread web redesign

**Status:** proposed

This proposal translates the [implementation brief](../redesign/HANDOFF.md) and
[study r3](../redesign/index.html) at `db46348` into one pull request per slice.
The owner approved the direction on Dec 19, 2026. Slices remain proposed
until the plan merges and the build records the owner's selection.

[Planning index](../plans.md)

**Goal** Staff can see which patients need attention and record an outcome where
they read the schedule. Patients can see what comes next and what has already
happened on the same visual timeline.

## Why

Staff currently scan a 960px column with section titles smaller than body text.
The timeline and checklist repeat doses, and future actions compete with overdue
ones. Today mixes late doses with missing schedules. My Day can feature a past
dose until its window closes.

## Decisions

1. Use Calm clinical, including warm paper, pine accents, serif titles and the day spread (owner, Dec 19, 2026).
2. Merge the staff timeline and checklist into one actionable timeline (owner, Dec 19, 2026).
3. Default to 100% text for staff and 112.5% for patients while keeping the device preference (owner, Dec 19, 2026).
4. Merge this plan and all pull requests through the redesign build on green, including all 11 slices. No separate owner testing or approval pause is required. Deployment remains separate (owner, Dec 19, 2026).

## Slices

Start with Slice 1. Verify its shared controls, typography, timeline and spread
on real screens before merge. Once it merges, Slices 2–11 can start
together. Each uses those production components and can be tested against the
existing routes without any other page redesign.

### Ownership and integration

Paths below start at `apps/web/src/` unless stated otherwise.

- Slice 1 keeps tokens and shared rules in `styles.css`. Move legacy page-only
  blocks, including responsive overrides, into sibling stylesheets named for
  the owning component (e.g. `Today.css`, `requests/StaffRequests.css`).
  Import them once from `styles.css`, preserving cascade layers, order and
  Tailwind processing. Check unmigrated pages before merge. Each page slice
  replaces its own legacy selectors in place, scopes new rules under its
  page root and removes superseded rules. For a page with no prior rules,
  import its scoped sibling stylesheet from its component. Avoid global overrides.
- Slice 1 owns the shared `days/day-dialog.tsx` shell and field presentation
  in `time.tsx` and `days/clinic-time.tsx`. Keep their props, parsing, focus
  return and busy behavior stable. Slice 5 owns administration content for
  both the day and rounds. Slice 6 owns the full schedule notice and pin UI.
  Slice 3 owns dashboard placement and Slice 9 owns card contents.
- Serialize remaining shared edits one at a time, starting from the latest
  merged version. The shared owner lands first when both changes are ready.
  A page needing a shared adjustment coordinates it with that owner. Keep
  test edits with the behavior they cover. In `Today.test.tsx`, Slice 3 owns
  dashboard assertions and Slice 5 owns destination and focus assertions.
  When both are ready, integrate Slice 3's edits to that test first. Rerun
  both flows after integration, including settings → clock, Today → dose,
  preview → conflict, rounds → dialog, and dashboard → requests. Shared
  files alone do not block starting a page slice.

### Rules for every slice

- Use the study's CSS values and nearest pattern (Decision 1). Replace local
  hex and slate/blue utilities as each surface migrates. Preserve all routes,
  query strings, API endpoints, payloads, write semantics, permissions, control
  behavior, validation, live updates and error recovery. Slice 1 may extend
  existing authenticated staff reads and subscriptions across staff routes
  for the header clock and count only. No changes to `apps/api` or
  `packages/contracts`.
- Keep tested accessible names, roles, headings, live regions, notification
  targets and keyboard focus paths except the deliberate checklist merge.
  Each page removes redundant default dose chips in its own markup. Keep
  an accessible description of the unrecorded state and the planned time.
  Never hide statuses globally. Retain dialog summaries, non-default dose
  labels, visitor decisions and reminder setting labels.
  Use a 2px pine focus ring, at least 4.5:1 text contrast and text, shapes or
  icons alongside color. Use `--ink-2` for secondary text on paper where
  `--ink-3` (#6b7774) falls below that threshold.
  Respect reduced motion, safe areas and text resizing. On coarse pointers
  provide 44px minimum targets, full-width primary row actions and bottom sheets.
- Use clinic-local dates and compare instants. Keep existing timezone, offset,
  window and refresh rules. Never infer a dose was missed, refused or given
  from the clock. Omit unavailable facts and retain visible uncertainty.
  Study names, counts, times and statuses are fictional.

### Verification for every slice

Run `npm run upshot -- plans check` from the root. Follow [the contributor
guide](../../AGENTS.md) for setup and a running fictional-data preview. Check
the web UI and `/api/health`. Run `npm run lint`, `npm run typecheck`,
`npm run test:api`, `npm run test:web` and `npm run build`. Require the current
head's aggregate `ci` and other required checks, including the platform checks
in [ci.yml](../../.github/workflows/ci.yml).

CI omits Playwright. Install Chromium with `npx playwright install chromium`
and run the named journeys locally, e.g. `npm run test:e2e -- routing.spec.ts staff-mobile.spec.ts`.
Names below omit `.spec.ts`. Add assertions to the matching component tests
and browser specs for changed behavior. Cover loading, empty, error, retry,
long text, keyboard and touch where applicable.

For **each slice**, include side-by-side screenshots of the running UI and
the linked study tab or pattern at phone and desktop widths (suggested 390px
and 1440px). Match state, data shape and clock where possible. For a single-size
drawing compare the other width against the same pattern and explain the reflow.
Check actual fonts, hierarchy, status cues, focus, target size and large text.
Require no clipping or horizontal page overflow. At 390px the reference
itself overflows on Patient day, Week, Preview and some phone frames. Reflow
the live content and record intentional differences. Supply the preview and a
short checklist with expected results. Complete independent review and address
findings before merging on the current green head (Decision 4).

### Slice 1: Shared styles, day components and navigation

- **Status:** in progress
- **Merge:** on green

Picked for a build from merged Plan PR https://github.com/octadecimal/medspread/pull/3 (9dbba9c6bcb5bbd851978680b728680d138b8aca) on Dec 19, 2026.

Mockup: [Direction, Patterns, Staff · Patient day and Patient · My Day](mockups/redesign/1.html)

**Outcome** Both shells and a loaded staff schedule exercise the shared design
before the page layouts change (Decisions 1–3).

**Changes for members** Staff get a wider workspace and a Today link. Both
roles see clearer controls, readable defaults and labelled phone navigation.
Staff see a time rail and spread on the existing patient day.

- Own `styles.css`, `main.tsx`, `TextSizePreferences.tsx`, `App.tsx`,
  `Breadcrumb.tsx`, `RouteError.tsx` and shared feedback in `catalog/resource.tsx`.
  Self-host Figtree 400–700 and Fraunces 500 via `apps/web/package.json` and
  root `package-lock.json`. Reserve Fraunces for titles, patient names and large
  times. Use rem sizes, tabular times/counts, study tokens, 8/12/18px radii,
  hairlines and card shadows. Cover forms, dialogs, notices, errors and toasts.
  Use pine for primary, given and complete, ember for attention, rose for
  missed, plum for refused and sky for events and neutral notices.
- Keep Small/Medium/Large and `data-text-size`. Before React mounts, use a
  valid saved choice or Small (100%) for boot, session checks, sign-in and
  Android server selection. Without a choice, apply staff Small or patient
  Medium (112.5%) before the authenticated shell paints. Recompute on session
  changes and logout without persisting defaults. Bind the radio selection
  to the effective value instead of sampling it once via `defaultChecked`.
  Preserve explicit choices across roles and reloads when storage works and
  in memory when it fails. Use underline navigation, secondary and ghost controls,
  and dot-and-label exception chips. Keep destructive actions
  rose and quiet with existing confirmation steps.
- Give staff a 1200px canvas, 60px desktop header, brand, Today first, clinic
  clock, account control, existing mobile destinations and More. Keep the
  patient masthead minimal with three equal labelled phone tabs.
- For the new header indicators, reuse existing staff endpoints only. Lift
  the assigned `/staff/requests` resource and event stream from the dashboard
  to the signed-in staff shell via `requests/request-resource.ts` and
  `requests/StaffRequests.tsx`. Share one subscription and refresh path
  across staff routes, preserving the distinct `/staff/requests/all` inbox.
  Count only assigned `sent` rows before the dashboard limit. Keep the exact
  link name “Requests” and describe a positive count via `aria-describedby`.
- Staff pages read `/clinic-settings` independently. Slice 1 owns wiring
  their successful reads and the `ClinicSettings.tsx` save response to the
  shell clock. Reuse the active page's timezone on Today, Patients, Groups,
  Rounds, Handoff, Scheduled Events and Settings. Where no page read runs,
  allow a staff-only header read. Coalesce concurrent reads, respect page
  refresh, timeout and retry behavior and invalidate older results on save. Never
  substitute the browser timezone. Keep page loads independent of header errors.
- Hide unknown, failed or stale indicators and revalidate on return to the
  foreground or reconnection. Respect session checks and request cancellation.
  Clear account-scoped state, streams and retries on logout or identity change.
  No staff reads or streams in patient or signed-out sessions.
- Introduce reusable day rail and spread components in `days/`. Bind them in
  `days/timeline.tsx` and `days/patient-day.tsx`, retaining the checklist until
  Slice 5 takes over. Use a tinted past rail, check, exception and hollow nodes,
  sky event squares and a current-clinic-day-only Now divider. Spreads show
  timed dots, event bands when available and a dashed current-time line,
  supporting a single row or stacked clinic slots. Include a meaningful
  `role="img"` summary. Keep unscheduled items in text.
- Provide a shared display clock in `days/`. Staff day currently has no
  timer. Recompute from the actual instant on mount, each minute, just after
  relevant planned instants, at clinic midnight and on focus or visibility
  return. At equality a dose is due. Only earlier doses are past. Refresh
  Now and elapsed labels in place without network polling or changing the
  selected date. Reschedule on day, timezone or slot changes and clean up
  timers and listeners on unmount. Preserve existing data refresh hooks.

**Verify** Run `text-size`, `staff-mobile`, `sign-in`, `requests` and `patient-day`.
Check shared time fields, dialog focus and cancellation on both a patient day
and a round. Exercise the routes using clinic settings in `events` and
`debug-scenarios`.
Replace the touch-only default expectation with both roles on both pointer
types. Check boot, direct settings loads, blocked storage, saved choices,
account switches and logout. In `apps/web/e2e/requests.spec.ts` require visible
Settings text in portrait, landscape and narrow desktop, keeping the existing
48px tab targets and fixed-bar checks. In `App.test.tsx` and
`Notifications.test.tsx` check exact link names, count updates, single reads
and subscriptions, timezone saves, reconnect, failed reads and isolation.
Check bundled fonts offline. Use fake time to cross a slot and midnight on
an idle schedule, resume a hidden tab and verify cleanup. Cover simultaneous
doses, events, missing times, DST transitions and a date other than today.

### Slice 2: Sign-in and account settings

- **Status:** in progress
- **Merge:** on green
- **Depends on:** Slice 1

Picked for a build from merged Plan PR https://github.com/octadecimal/medspread/pull/3 (9dbba9c6bcb5bbd851978680b728680d138b8aca) on Dec 19, 2026.

Mockup: [Sign in and Patterns · Form](mockups/redesign/2.html)

**Outcome** The entry screen and settings use the shared brand, spread and forms.

**Changes for members** The desktop sign-in form sits beside a pine brand panel.
Phones show one column. Settings group related fields in cards.

Own `SignIn.tsx`, `AndroidServer.tsx`, `ClinicSettings.tsx`, `PasswordSettings.tsx`,
`NotificationPreferences.tsx`, `DebugNotifications.tsx` and `requests/StaffDirectory.tsx`.
At 1000px and up use a decorative spread and “Every dose, in its place.”
Keep “Try the demo”, “Login as Demo Staff” and “Login as Demo Patient” as
currently gated tiles. Preserve hosted and local sign-in, server choice,
device settings, admin/debug visibility and confirmation flows.

**Verify** Run `sign-in`, `text-size` and `debug-scenarios`. Check both sides of
1000px, account loading and failure, demo visibility, role changes, password
errors and notification states with test doubles.
Save a timezone and verify the header updates immediately across navigation.

### Slice 3: Staff Today

- **Status:** in progress
- **Merge:** on green
- **Depends on:** Slice 1

Picked for a build from merged Plan PR https://github.com/octadecimal/medspread/pull/3 (9dbba9c6bcb5bbd851978680b728680d138b8aca) on Dec 19, 2026.

Mockup: [Staff · Today](mockups/redesign/3.html)

**Outcome** The dashboard uses the clinic spread and shell from Slice 1.

**Changes for members** Staff see late doses first, the next round and assigned
requests beside the worklist.

Own `Today.tsx` and the dashboard wrapper around the existing `StaffRequests`
sibling in `App.tsx`. Keep layout rules in `Today.css`. Show date and
patient count, primary Medication rounds, secondary
Groups and Shift handoff, and an icon named Refresh. Use existing
`PatientDaySummary[]`, `days/dose-summary.ts` and clinic settings. Compute past
pending, given/total and next eligible round time and size before truncating
Coming up. Group that list by time with relative labels and retain its limit.

Sort attention by past planned time, then delayed/missed/refused, then schedule
issues. Expand late rows by default with elapsed minutes and Record links to
`doseHeadingId`. Keep the schedule fallback for carryovers without local targets.
Caption missed/refused rows “Outcomes to review today”. Count clear patients
only with sufficient data. Keep missing, stale and incompatible days visible.
Use planned times on the clinic axis. Summaries lack events and per-day windows.

**Verify** Run `debug-scenarios`, `requests` and `staff-mobile`. Test severity ties,
a round larger than the list limit, partial reads, midnight, received doses,
carryovers, both link destinations and request updates in the right rail.

### Slice 4: Patients list, patient header and navigation

- **Status:** in progress
- **Merge:** on green
- **Depends on:** Slice 1

Picked for a build from merged Plan PR https://github.com/octadecimal/medspread/pull/3 (9dbba9c6bcb5bbd851978680b728680d138b8aca) on Dec 19, 2026.

Mockup: [Patterns · List of people and Staff · Patient day](mockups/redesign/4.html)

**Outcome** Patient rows use the shared mini spread, forms and underline tabs.

**Changes for members** Staff can scan progress and exceptions, then change the
selected day from one compact date control.

Own `patients/Patients.tsx` and `patients/patient-tabs.tsx`. Keep row links,
given counts, archived and unavailable states, targeted refresh, add/edit
defaults and archive confirmation. Show initials, name, username and accurate
window metadata. Label a patient or clinic default as such when a daily override
is unknown. Keep the native input, previous/next day or week, Today jump,
Activity exception, URL history and keyboard tab semantics.

**Verify** Run `routing`, `patient-day` and `staff-mobile`. Check row return focus,
direct loads, missing summaries, archival, week boundaries, history navigation
and draft preservation across all six tabs.

### Slice 5: One actionable staff day and outcome dialogs

- **Status:** in progress
- **Merge:** on green
- **Depends on:** Slice 1

Picked for a build from merged Plan PR https://github.com/octadecimal/medspread/pull/3 (9dbba9c6bcb5bbd851978680b728680d138b8aca) on Dec 19, 2026.

Mockup: [Staff · Patient day, Patterns · Dialog and Preview changes](mockups/redesign/5.html)

**Outcome** The staff rail from Slice 1 becomes the only dose worklist on the
patient day (Decision 2).

**Changes for members** Staff read events, record outcomes and correct a dose
in one place. The next dose, progress and day facts sit alongside it.

- Within `days/`, own `patient-day.tsx`, `timeline.tsx`, `dose-checklist.tsx`
  and `administration-dialog.tsx`. Use Slice 1's dialog shell and keep the
  checklist module's shared exports. Preserve every dose, number, strength,
  instructions, time, pin, cancellation reason, status, history and action
  eligibility. Show actual Given times only when supplied. Use ember for
  overdue outstanding rows, solid Given there and quiet segmented future
  controls. Use Slice 1's clock for action emphasis, elapsed time, progress
  and next dose. Retain Delayed through View record, corrections and pin/unpin.
- Preserve the Daily timeline region, `doseHeadingId`, conflict markers,
  highlighting and review actions. Retire the redundant checklist heading
  and retarget the jump to the merged rows. Keep a focusable
  `dose-checklist-heading` fallback on the merged
  surface for links, review and dialog return. Preserve rounds' own fallback.
  Own `days/schedule-problems.tsx` and update obsolete checklist references
  and their tests, retaining the review targets. Check issue messages in
  preview, adjustment and rounds as well as on the schedule.
- Use recap, fields and one primary footer action in administration dialogs.
  Put the next dose, ring/counts, spread and supported facts in a 340px rail.
  Stack it below the timeline and wrap actions below 1000px. Omit generation
  time because `DayPlan` has none.

**Verify** Update checklist assertions in `days/patient-day.test.tsx`,
`Today.test.tsx` and `apps/web/e2e/patient-day.spec.ts` to prove uniqueness and
focus. Replace the visible Pending chip and equal-height row assertions with
checks for accessible state, actions and wrapping at 320px and desktop. Verify
idle overdue transitions without focus loss. Run `patient-day`, `my-day-live`
and `debug-scenarios`. Exercise unslotted,
busy and archived days, deep links, conflict focus, pinning, all outcomes,
history, corrections, dialog dismissal and focus after a trigger disappears.

### Slice 6: Preview changes and schedule review

- **Status:** in progress
- **Merge:** on green
- **Depends on:** Slice 1

Picked for a build from merged Plan PR https://github.com/octadecimal/medspread/pull/3 (9dbba9c6bcb5bbd851978680b728680d138b8aca) on Dec 19, 2026.

Mockup: [Staff · Preview changes, Staff · Patient day and Patterns · Dialog](mockups/redesign/6.html)

**Outcome** Shared spreads compare the saved day and its proposal on one axis.

**Changes for members** Staff see when the schedule is ready, what would move
before applying a preview and which doses need review.

Own `days/what-if-schedule.tsx` and all of `days/schedule-review.tsx`, including
both branches of the status bar, adjustment, recovery and `PinDialog`.
Make Generate schedule secondary when ready and primary only before
generation. Use Slice 1's dialog shell, recap and time fields. Style issue
lists through the review wrapper without editing Slice 5's checklist copy.
Use the saved day, draft overrides and result assignments. Pair stacked
spreads with explicit change rows. Keep unresolved items, warnings, previous
times, stale results and retries distinct. Use the ember review bar and
existing conflict links. Slice 5 owns the destination row treatment.

**Verify** Run `patient-day` and `events`. Check ready and ungenerated states,
pin and unpin, dialog focus and time validation. Cover resume, event and pin changes,
unchanged doses, infeasible and partial proposals, stale versions, apply,
cancel and retry. Verify only eligible proposals can apply and conflict links
reach the correct heading, dose or editor.

### Slice 7: Patient Week and Activity

- **Status:** in progress
- **Merge:** on green
- **Depends on:** Slice 1

Picked for a build from merged Plan PR https://github.com/octadecimal/medspread/pull/3 (9dbba9c6bcb5bbd851978680b728680d138b8aca) on Dec 19, 2026.

Mockup: [Staff · Week and Patterns](mockups/redesign/7.html)

**Outcome** Seven shared spreads use the same time scale. Activity uses dated
read-only cards.

**Changes for members** Staff can compare days, expand events and outcomes and
trace changes back to the patient record.

Own `patients/PatientWeek.tsx` and `patients/PatientActivity.tsx`. Keep day links,
planned changes against the prior baseline, missing plans, individual failures
and retries. Preserve effective and original times, received outcomes,
carryovers, activity ordering, pagination and links.

**Verify** Run `routing` and `debug-scenarios`. In `patients/PatientWeek.test.tsx`
verify pending rows remain accessible without a chip. Check seven dates on one axis,
keyboard expansion, partial failures, DST, cross-date outcomes, date grouping,
loading more history and following a dose link.

### Slice 8: Patient My Day

- **Status:** in progress
- **Merge:** on green
- **Depends on:** Slice 1

Picked for a build from merged Plan PR https://github.com/octadecimal/medspread/pull/3 (9dbba9c6bcb5bbd851978680b728680d138b8aca) on Dec 19, 2026.

Mockup: [Patient · My Day](mockups/redesign/8.html)

**Outcome** My Day uses the shared read-only timeline and patient scale (Decision 3).

**Changes for members** The next eligible medication time comes first, followed
by a compact Next Event. Past unrecorded doses stay visible in the schedule.

Own `MyDay.tsx`. For an approved day, skip past, unscheduled, closed-window and
resolved medications in the hero. Keep a dose due now eligible until its time
passes. Re-evaluate with Slice 1's clock, including window-end boundaries,
without waiting for a data change. Keep
none-left, closed and unavailable states distinct. Drop the Scheduled chip.
Show actual Given times and “Not recorded yet — check in with staff” for past
outstanding doses. Retain delayed status, closed-window detail, reminder
focus, moved-time context and live announcements. Expose no staff actions.

**Verify** Run `my-day-live`, `sign-in` and `text-size`. Replace visible Scheduled
expectations in `MyDay.test.tsx`, `App.test.tsx` and `apps/web/e2e/my-day-live.spec.ts`
with accessible dose, time and unrecorded-state checks. Prove a refresh or
disconnect retains that row until the new outcome arrives. Advance a fixed clock
through due time, window close and midnight. Check no future doses, delayed
and given items, reassigned reminders, reconnect and live staff updates.

### Slice 9: Patient and staff requests

- **Status:** in progress
- **Merge:** on green
- **Depends on:** Slice 1

Picked for a build from merged Plan PR https://github.com/octadecimal/medspread/pull/3 (9dbba9c6bcb5bbd851978680b728680d138b8aca) on Dec 19, 2026.

Mockup: [Patient · Requests, Staff · Today and Patterns](mockups/redesign/9.html)

**Outcome** Both roles use the shared form and card styles with the assigned
feed established in Slice 1.

**Changes for members** Patients choose a tile, compose one request and follow
its progress. Staff review cards in the dashboard and tabbed inbox.

Own `requests/PatientRequests.tsx`, `requests/RequestList.tsx` and the card,
tabs and inbox UI in `requests/StaffRequests.tsx`. Keep meal defaults, prep
summary, real recipient selection, per-visitor decisions, batch ordering,
filtering, request IDs, hashes and focus restoration. Never invent a staff
recipient or mark a visitation batch “Approved” from the sample. Keep the
actual visitor statuses and summary.

**Verify** Run `requests` and `staff-mobile`. Check all composers, no recipients,
mixed visitor decisions, keyboard tabs, completed filters and links, assigned
versus all-staff counts and live updates across sessions.

### Slice 10: Rounds, Groups and Shift handoff

- **Status:** in progress
- **Merge:** on green
- **Depends on:** Slice 1

Picked for a build from merged Plan PR https://github.com/octadecimal/medspread/pull/3 (9dbba9c6bcb5bbd851978680b728680d138b8aca) on Dec 19, 2026.

Mockup: [Staff · Rounds and Today · Coming up](mockups/redesign/10.html)

**Outcome** Staff worklists use the shared time headings, controls and feedback.

**Changes for members** Phone users can read each time group and reach its
actions without hunting across a wide row.

Own `rounds/MedicationRounds.tsx`, `attendance/Groups.tsx` and `ShiftHandoff.tsx`.
Preserve unscheduled doses, missing schedules, timezone labels, record and
retry flows, group expansion and attendance saves. Keep shift start validation,
latest corrections first, schedule issues and open requests distinct.

**Verify** Run `staff-mobile` and `debug-scenarios`. In `rounds/MedicationRounds.test.tsx`
verify pending doses remain actionable without a chip and delayed states
remain visible. Test a round through dialog
return, attendance save and failure, overnight shift, invalid start, partial
data, refresh and schedule links on touch and keyboard.

### Slice 11: Catalogs, scheduled events and patient editors

- **Status:** in progress
- **Merge:** on green
- **Depends on:** Slice 1

Picked for a build from merged Plan PR https://github.com/octadecimal/medspread/pull/3 (9dbba9c6bcb5bbd851978680b728680d138b8aca) on Dec 19, 2026.

Mockup: [Patterns · List of things and Form](mockups/redesign/11.html)

**Outcome** Catalogs and patient editors share the form patterns from Slice 1.

**Changes for members** Staff see quieter lists, clearer field groups and
validation beside the affected fields.

Own `catalog/Catalog.tsx`, `catalog/Medications.tsx`, `catalog/Meetings.tsx`,
`catalog/meeting-fields.tsx`, `events/ScheduledEvents.tsx` and `days/day-settings.tsx`.
Use Slice 1's shared time fields.
Cover patient Medications, Events and Settings, day creation, inherited change
review and schedule feedback. Keep field names, recurrence and exception
rules, scopes, drafts, invalid-field focus, archive and cancellation safeguards.
Keep review navigation and date/time parsing intact.

**Verify** Run `events`, `patient-day` and `routing`. Exercise catalog and patient
editors, invalid inputs, daily versus ongoing edits, inherited updates,
scheduled event exceptions, pins, review links and unsaved drafts across tabs.

## Considered and set aside

Keeping separate schedule and checklist views duplicates every dose and
forces staff to find it twice (Decision 2).

## Risks

- A sampled chart can imply greater precision than the source data supports.
  Keep counts independent of drawable dots. Deduplicate by obligation ID,
  respect cancellations and received administrations, and flag incomplete data.
- The study emphasizes individual late actions while the brief limits primary
  buttons. Reserve a single pine primary for the view or active form and treat
  overdue Given as the row-specific exception. Check several late doses together.
- The patient wording follows the owner’s brief. No separate copy review is
  recorded. Keep the wording visible in the My Day screenshot comparison.
