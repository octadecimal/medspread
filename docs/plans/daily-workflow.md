# Automatic daily schedules and workflow fixes

**Status:** proposed

This plan came out of a functionality, usability and workflow review of the
development app on Dec 23, 2026. No slice is authorized. Everything outside the
numbered decisions is a proposal, and merging this plan approves the proposals.

[Planning index](../plans.md)

**Goal** Every active patient has a medication schedule at the start of each
clinic day without staff making it. Anyone can start the development app at any
hour and show both sides of a working clinic. Staff can record, find and hand
over doses with fewer steps, and patients keep seeing their day while staff
review it.

## Why

Staff must open every patient, choose **Create patient day** and then
**Generate schedule**, every day. Until they do, Today lists the patient as
"No schedule yet" and My Day says "Your schedule is not available yet." Nothing
in the API creates or generates a day on a clock.

The review used a fresh database seeded at about 7:25 PM clinic time, at desktop
width and at 412px. It also found:

- **Demo:** On a new database both demo sign-in buttons fail with "Invalid
  credentials" until someone signs in another way and runs **Seed clinic**.
  Seeded in the evening, 27 of 62 doses were past their planned time and all 13
  patients needed attention.
- **Late starts:** Generating a new day at 7:26 PM placed 4 of 6 doses in the
  morning, so they were hours late the moment they were saved.
- **Recording:** Record on Today is a link to the patient's schedule. Medication
  rounds records in a dialog, but the page opens at the first round of the day
  and was about 11,000px tall on a phone.
- **Handover:** Doses left without an outcome disappear from Today at midnight,
  and Shift handoff doesn't list them.
- **Patients:** Planned doses and events leave My Day whenever staff have
  something to review. This was read from the code, not seen live. "Next Event"
  ignored an event that was in progress.

## Decisions

1. A server-side scheduler generates each patient's medication schedule at midnight (owner, Dec 23, 2026).
2. One plan covers the midnight scheduler, demo readiness, and all the screen and workflow fixes from the review (owner, Dec 23, 2026).
3. A demo can record its own doses when `MEDSPREAD_DEMO_MODE=1` is set. The mode is off unless set and refused outside local testing mode (owner delegated the choice to the planning coordinator, Dec 23, 2026).
4. When a schedule first made during the day can't fit every dose, save nothing, list the patient under Needs attention with the reason, and let staff lower that day's count (owner delegated the choice to the planning coordinator, Dec 23, 2026).
5. While staff review a change, patients keep their events and recorded doses. A short note that staff are updating them replaces the unreviewed planned times (owner delegated the choice to the planning coordinator, Dec 23, 2026).
6. Yesterday's unrecorded doses appear in a section on Shift handoff, and as one line on Today that links to rounds for that date (owner delegated the choice to the planning coordinator, Dec 23, 2026).
7. The automatic run does not apply changed ongoing settings to a generated day. Staff keep using **Review refresh** (owner delegated the choice to the planning coordinator, Dec 23, 2026).
8. After an outage, plan the whole day for patients who had a schedule the day before. Their morning doses show as past planned time until staff record what happened. Patients with no schedule the day before, such as new admissions, are planned from the current time (owner delegated the choice to the planning coordinator, Dec 23, 2026).
9. A timezone change rebuilds automatic schedules that nobody has touched. Any other current plan still blocks the change (owner delegated the choice to the planning coordinator, Dec 23, 2026).

Decision 8 follows from the review data. A medication whose allowed window has
closed can't be placed, and then the whole schedule fails. In the seeded clinic,
11 of 13 patients have a medication whose window closes by 9:30 AM, so planning
from the current time after a long outage would leave them with no schedule.

## Slices

The order puts the scheduler and demo work first.

- **Can start together now, once authorized:** Slices 1, 3, 5, 6, 9, 11, 12 and
  14.
- **Can start after a mockup is approved:** Slices 7, 8 and 13.
- **After Slice 1:** Slice 2.
- **After Slice 2:** Slices 4 and 15, and Slice 10 with a mockup.

Slice 1 alone reaches the first milestone. With the API running across clinic
midnight and nobody using the app, every active patient whose doses fit has a
schedule for the new day on Today, in rounds and on My Day.

### Ownership and integration

These files are shared. They set the merge order, not when a slice can start.
The slice that merges second rebases and reruns the other slice's checks.

- `packages/contracts/src`: Slice 1 adds an activity action, Slice 5 a field on
  the day summary, and Slice 11 a field on My Day. One owner edits it at a time.
- `apps/api/src/main.ts`: Slices 1, 3 and 4. Startup finishes the demo seed
  before the first automatic pass, whichever of Slices 1 and 3 merges first.
- The automatic run: Slices 1, 2, 4 and 15. Slice 2 puts the choice between the
  whole day and the current time in one function. Slice 4 adds a case to it.
- `apps/web/src/Today.tsx`: Slices 5, 6, 8, 9 and 12. Slice 8 reorders the page,
  so its owner integrates the others' controls.
- `apps/web/src/MyDay.tsx`: Slices 11, 12 and 14. Slice 14 alone decides which
  events count as current or next. Slice 11 only shows the existing event card
  during a review.
- `apps/web/src/rounds/MedicationRounds.tsx`: Slices 5, 6 and 7. Slice 6 owns
  moving the outcome dialog into its own file. Slice 5 then edits it there.
- `apps/web/src/days/day-dialog.tsx`: Slices 6 and 7 both need a page to choose
  where focus goes after a save. The first to merge adds that option.
- `apps/web/src/days/administration-dialog.tsx` and
  `apps/web/src/ShiftHandoff.tsx`: Slices 9 and 12.
- `apps/web/src/days/schedule-review.tsx`: Slices 2, 10 and 12.
- `apps/web/src/days/what-if-schedule.tsx`: Slices 5 and 12.
- `apps/api/src/database/clinic-seed.ts`: Slices 3 and 4.
- README: each slice edits only the sentences its change makes wrong.

No slice is expected to need a migration, a new dependency or a change to
`apps/web/src/styles.css`. Slice 5 changes what the API accepts and stores in an
existing column, and explains why that is enough. A slice that finds it needs
one of these tells the build coordinator first, because those files have one
owner at a time, and follows the contributor guide on migrations.

### Rules for every slice

- Follow the [contributor guide](../../AGENTS.md). Keep existing permissions,
  patient scoping, version checks, receipts and recorded outcomes as they are
  unless the slice says otherwise.
- Keep the [redesign](redesign.md) look, including its rules for accessible
  names, focus, text size and touch targets. Where a slice has no mockup gate,
  reuse an existing pattern from the same page.
- Never infer that a dose was given, missed or refused from the clock. The one
  exception is the demo recorder in Slice 4, which only touches fictional
  patients.
- Assume an installed Android app can be older than the API. New response fields
  are optional, and existing values keep their meaning.

### Verification for every slice

Run `npm run lint`, `npm run typecheck`, `npm run test:api`,
`npm run test:web` and `npm run build`, then the slow checks named in the slice.
Browser spec names below omit `.spec.ts`. Provide a preview on fictional data
with a short checklist. Slices that change a page include phone and desktop
screenshots, paired with the mockup when there is one. The aggregate `ci` check
must pass on the current head.

### Slice 1: Schedules at clinic midnight

- **Status:** in progress
- **Merge:** after testing

Picked for a build from merged Plan PR https://github.com/octadecimal/medspread/pull/29 (61c6459854dfad719dd6c302375014d662f89cb2) on Dec 23, 2026.

**Outcome** The API gives every active patient a generated schedule for the new
clinic day shortly after midnight, and catches up after a restart until the
patient's medication window opens.

**Changes for members** Staff no longer create and generate each patient's day
in the morning. Patients see the new day from just after midnight. The patient's
Activity tab shows "Schedule generated automatically".

The slice covers:

- **A repeated check, not a timer set for midnight** (Decision 1). Once at
  startup and then every minute, the API looks for active patients with no
  generated schedule for today's clinic date. One pass runs at a time. This
  covers restarts and daylight saving changes. Take the date and the start of
  the day from the helpers in `schedule-time.ts`, since some zones have no
  12:00 AM on a clock-change day.
- **Which days qualify.** A patient with no day for today, or a day still in
  `draft`. Never touch a day that is approved or needs review, a draft with a
  recorded outcome, or a draft whose ongoing settings have changed since it was
  created. Today already lists those for staff.
- **Drafts staff prepared.** Keep their edits and pinned times as inputs to the
  schedule. Wait until 10 minutes after the last entry for that day in the
  schedule activity log, so the run doesn't cause a version conflict under an
  open form. Automatic entries don't start that wait.
- **Only before the window opens.** Plan the whole window while it is still
  ahead. The window opens at its first half-hour slot that day, taken from the
  scheduler's own slot grid. That is the first valid slot after a skipped hour,
  and the earlier of two repeated times. Treat the first 30 minutes of the
  clinic day as before the window, so a window that opens at midnight still
  works. Later starts belong to Slice 2, and until it merges staff generate
  those by hand as they do now.
- **The same write path as staff.** Create the day with the existing day
  service, then use the existing preview and apply steps with their version
  checks and receipts. Apply only an optimal or feasible result with nothing
  unresolved. If staff change the day meanwhile, the staff change wins and the
  next pass looks again. Use a new idempotency key for each attempt.
- **Failures.** Save no times when there is no complete schedule. The preview
  already stores its result, so don't retry a day whose current version has a
  stored result proving that the doses can't fit, or that an event's start time
  doesn't exist that day. This holds after a restart. Ignore stored results that
  used a resume time or trial changes. After a search limit or an error, retry
  after 5 minutes, then 15, then hourly. One patient's failure doesn't stop the
  others. Log failures without patient details.
- **Fair use of the solver.** Wait for each patient to finish before queueing
  the next. A staff request then waits for at most one automatic solve. Solving
  took about 1 second per patient in the review, and 2 seconds is the limit.
- **Activity.** Add an automatic action to the schedule activity log, separate
  from "Schedule applied". The caller inside the API chooses it. HTTP requests
  can't. The action column is free text, so this needs no migration.
- **Patients with no medications** also get a day, so their events appear.
- **Start it from the API launcher** in `main.ts`, not from `createApp`, and
  stop it on shutdown. The API tests and the Playwright API use `createApp` and
  create days by hand, so a background run would race with them.
- **README.** Update **Daily workflow** steps 2 and 3. They should say that
  schedules appear on their own and when staff still create or generate one.

**Verify** API tests with a controlled clock cover: midnight in
America/Los_Angeles, both clock changes with a window that opens inside the
skipped and the repeated hour, a zone that skips midnight, a restart before and
after the window opens, a window that opens at midnight, and two passes in a row
producing one schedule. They also cover each kind of day that must be left
alone, a prepared draft with a pin, a staff edit during the solve, an infeasible
patient among feasible ones, and the retry limits. Assert that a staff preview
requested during a 13-patient run completes before the run does. Extend
`schedule-runtime-smoke.cjs` so the built launcher generates a schedule with no
request that creates one. In the preview, move the clinic day over midnight and
check Today, rounds and My Day.

### Slice 2: Schedules first made during the day

- **Status:** in progress
- **Merge:** after testing
- **Depends on:** Slice 1

Picked for a build from merged Plan PR https://github.com/octadecimal/medspread/pull/29 (61c6459854dfad719dd6c302375014d662f89cb2) on Dec 23, 2026.

It extends the automatic run and its rules for which days qualify, so it can't
start before Slice 1 merges.

**Outcome** A patient whose schedule is first made after the medication window
opens still gets one, whether the API or a staff member makes it.

**Changes for members** A patient admitted during the day gets a schedule
without staff generating it, and none of its doses start out late. After an
outage, patients who were already in the clinic get their whole day, with the
morning doses waiting to be recorded. When staff choose **Generate schedule**
for today, it plans from now.

The slice covers:

- Lifting the limit in Slice 1 that stops the run once the window opens, and
  choosing the start (Decision 8). Plan the whole day when the patient has a
  generated day for the previous clinic date. Otherwise pass the current time
  as the existing saved resume time (`scheduleFrom`), so later updates to that
  day respect it. Round it up to the minute, but use the exact time when
  rounding would reach the next clinic day, which the API refuses.
- Waiting for a patient with no schedule the day before until 10 minutes after
  the last change to the patient's day or ongoing settings, so staff can finish
  entering medications. Ongoing changes have no saved time, so the run remembers
  when it first saw the patient's current version. A restart starts that wait
  again. A patient who still has no medications then gets a day for their
  events, as in Slice 1.
- Planning from now with the manual button, only for today and only when the day
  has not been generated. Past and future dates keep planning the whole window.
  Set this in the web app so the API contract doesn't change.
- Adding no control for an earlier start. **Adjust remaining day** already
  accepts any time that day, including the start of the window, for example when
  doses were given on paper. Change its help text, which now says to set a later
  start.
- Leaving the day not generated when the doses can't fit (Decision 4). A stored
  proof of that also stops retries for the same version of the day when it
  planned from the same start or an earlier one, since a later start only
  leaves less time. A failure from a later start, or one with trial changes,
  doesn't count, whoever asked for it. When staff change the day, the run tries
  again under Slice 1's waiting rule.

**Verify** API tests cover an evening admission that fits, one that doesn't and
then does after staff lower the count, an admission with events and no
medications, a fixed time that has passed, a start after the window closes and
in the last minute of the day, and a failed preview from a later time that
doesn't stop the run. They also restart at 2 PM with patients who did and didn't
have a schedule the day before. Component tests cover the manual default for
today, past and future dates. Add a `patient-day` journey that generates today
after the window opens and finds no dose before the start time. Fix the clock in
existing journeys that generate today, because CI runs at any hour.

### Slice 3: A demo clinic on first start

- **Status:** in progress
- **Merge:** after testing

Picked for a build from merged Plan PR https://github.com/octadecimal/medspread/pull/29 (61c6459854dfad719dd6c302375014d662f89cb2) on Dec 23, 2026.

**Outcome** Starting the development API on an empty database gives a clinic
that looks right at any hour, and both demo sign-in buttons work at once.

**Changes for members** Developers and demo hosts no longer sign in as a test
account to seed the clinic first.

The slice covers:

- Seeding from the API launcher before it accepts requests or starts the
  automatic run, when local testing mode is on and the database has no patients.
  Use the condition that enables the local Debug tools today, which requires
  `NODE_ENV=development`. Leave out the hosted mode. Its Debug tools need an
  administrator, and the demo accounts have a public password.
- `MEDSPREAD_SEED_DEMO=0` to start empty. Without it, dropping the database and
  then restarting the API seeds it again. Explain both in the README.
- Starting normally, with a logged warning, if seeding fails. The seed is one
  transaction, so nothing partial remains.
- Recording every dose that is already due today as given, except one missed,
  one refused and one delayed dose, and everything for the late-wake patient and
  the patient with a schedule conflict. The patient whose ongoing settings
  changed keeps that change, and their due doses are recorded.
- Recording no outcome or attendance for a dose or event that isn't due yet. The
  seed now records some of these whatever the time.
- Giving the intake patient a plan that can't fit, such as four doses six hours
  apart in a 16-hour window. An ordinary draft would be generated by Slice 1 or
  2 within minutes. This one stays as an example of a schedule that needs staff,
  and lowering the count to three fixes it. This works with or without those
  slices.

**Verify** `debug.test.ts` seeds at 12:30 AM, 8 AM, 2 PM and 9:30 PM clinic
time. At each, the only past doses with no outcome belong to the late-wake and
conflict patients, the intake patient has no planned times, and nothing later
than the seed time has an outcome or attendance. Launcher tests
cover an empty database, one with patients, the opt-out, testing mode off, and
production. Run `debug-scenarios` with testing mode on, because CI skips it. In
the preview, start on a new database file and use both demo buttons.

### Slice 4: Demo mode that keeps itself current

- **Status:** in progress
- **Merge:** after testing
- **Depends on:** Slice 2

Picked for a build from merged Plan PR https://github.com/octadecimal/medspread/pull/29 (61c6459854dfad719dd6c302375014d662f89cb2) on Dec 23, 2026.

It adds a step to the automatic run, and a case to Slice 2's choice of when a
day is planned from its start.

**Outcome** With demo mode on, a seeded clinic left running or started days
later still looks staffed.

**Changes for members** None unless a demo host turns the mode on.

The slice covers:

- `MEDSPREAD_DEMO_MODE=1` (Decision 3). The API refuses to start with it outside
  local testing mode, as it already does for the testing flag in production.
- Acting only on active patients listed in the saved **Seed clinic** receipt,
  which also lists an archived one.
- Planning the whole day for these patients whenever the API starts, even with
  no schedule the day before. Their morning doses are recorded in the same pass.
- Recording due doses as given at their planned time, in time order, under a
  clearly fictional staff name, for today and the previous clinic day. Use the
  existing recording service, then keep the day approved in the same write, as
  the seed does. Nothing moves, because each dose is given when it was planned.
  Asking for a replan instead could fail around a delayed dose and leave the day
  in review.
- Leaving alone doses that have an outcome or are delayed, days that need
  review, and the late-wake patient on the day the clinic was seeded.

**Verify** API tests start a clinic seeded two days earlier at 2 PM and check
that the demo patient has a complete approved day with its past doses given.
They also run a pass over the freshly seeded clinic and check that its delayed
dose, conflict, late-wake and archived patients are unchanged and no other day
enters review. Check that an unseeded patient gets no recorded outcome, that a
second pass adds nothing, and that the API refuses the flag in production and
with testing mode off. In the preview, leave the clinic running past several
planned times.

### Slice 5: Say why a schedule can't be made

- **Status:** in progress
- **Merge:** after testing

Picked for a build from merged Plan PR https://github.com/octadecimal/medspread/pull/29 (61c6459854dfad719dd6c302375014d662f89cb2) on Dec 23, 2026.

**Outcome** When a schedule can't be made or updated, Today and rounds name the
cause and lead to the place where staff can fix it.

**Changes for members** Today shows the reason under "Schedule not generated".
After recording a dose in rounds, a failed update names the medication and the
rule instead of listing general rules, and links to the patient's schedule.

The slice covers:

- Specific messages for each scheduling rule, written where the scheduler
  reports the problem. It already knows the medication, the limit and the time
  left, for example: "Gabapentin needs 4 h between doses. 2 doses can't fit
  before 10:00 PM." The stored result carries the text, so rounds and the
  patient schedule show it with no contract change.
- An optional text field on the staff day summary with the first cause from the
  last failed attempt at the day's current version, when the day is not
  generated or needs review. Read it from the stored result, so Today doesn't
  load any rules.
- Leaving out previews made with **Preview changes**, which test times staff
  haven't saved. One that sets only a resume time is stored exactly like
  **Adjust remaining day**. Have that dialog always send its trial changes,
  empty when there are none, and let the API accept and store the empty value.
  The existing `overrides` column then marks every trial, so no migration is
  needed. An older Android app doesn't send it, so its resume-only trial can
  still show as a cause until the next change to the day.
- A link to the patient's schedule from the rounds notice. Offer **Retry
  schedule update** only after a search limit or a failed request, as the
  patient schedule already does. Keep saying that the outcome was saved.

**Verify** Scheduler tests cover each rule's wording, with and without a
medication. API tests cover a current failure, one made stale by an edit, a
Preview changes result with only a resume time, a failed **Adjust remaining
day**, and staff-only access. Component tests cover a summary with and without
the field. Extend `patient-day` with a dose recorded in rounds whose update
can't fit, and follow the link. Run the staff Today cases in
`visual-accessibility`.

### Slice 6: Record a dose from Today

- **Status:** in progress
- **Merge:** after testing

Picked for a build from merged Plan PR https://github.com/octadecimal/medspread/pull/29 (61c6459854dfad719dd6c302375014d662f89cb2) on Dec 23, 2026.

**Outcome** Staff record an outcome from Today in the same dialog that rounds
uses, without leaving the page.

**Changes for members** **Record** under Needs attention opens the outcome
dialog. The patient's name still opens the schedule.

The slice covers:

- Moving the outcome dialog and its follow-up schedule update out of
  `MedicationRounds.tsx` into a shared component. Rounds keeps its behavior,
  including the lock while an update runs.
- Turning the Record links into buttons with the same accessible names. After a
  save, move focus to the next Record button, or to the Needs attention heading
  when none is left.
- Refreshing Today after the update. Today's minute refresh must not close an
  open dialog or lose a draft.

**Verify** Component tests cover save, cancel, a version conflict, a failed
update and a refresh while the dialog is open. Add a keyboard and a phone-width
journey to `staff-mobile`, and rerun the rounds journeys in `patient-day`.
Update the staff Today case in `visual-accessibility`, which expects Record to
be a link.

### Slice 7: Open rounds where the work is

- **Status:** proposed
- **Gates:** a phone and desktop mockup of Medication rounds is approved

**Outcome** Medication rounds opens at the first round with work left, and
finished rounds take little space.

**Changes for members** Staff no longer scroll past completed rounds.

The slice covers:

- Starting at the earliest round today that has a dose with no outcome,
  otherwise at the next round. Other dates start at the top.
- Collapsing or filtering finished rounds, as the mockup decides. They stay
  reachable by keyboard, and so do corrections.
- Keeping the page still when a dose is recorded or the data refreshes. The
  Record button is gone after a save, so move focus to the heading above that
  dose (its round, or Unscheduled doses) without scrolling, or to the page
  heading if that section is gone. Cancel still returns focus to the button, and
  opening the page still focuses the page heading.

**Verify** Component tests cover a morning, an evening and a finished day, plus
a past date. Extend `patient-day` and `staff-mobile` to check the first visible
round at 412px and the position after recording. The `patient-day` check that
the page heading has focus after a save changes to match. Add rounds to the axe
checks in `visual-accessibility`.

### Slice 8: Today on a phone

- **Status:** proposed
- **Gates:** a phone mockup of staff Today is approved, including where Slice 9's line goes

**Outcome** Staff can see the next round on a phone without scrolling past the
whole Needs attention list.

**Changes for members** On phones, Today is shorter and Coming up is easy to
reach. The desktop layout stays the same.

The slice covers:

- The order and density the mockup sets. Today was about 7,100px tall at 412px
  in the review.
- Keeping late doses the most prominent item, showing the full count of anything
  collapsed, and keeping reading order the same as visual order.

**Verify** Component tests cover many late patients, none, and incomplete
summaries. Extend `staff-mobile` at 412px and `text-size` at the largest text
setting. Run the staff Today cases in `visual-accessibility`.

### Slice 9: Hand over yesterday's unrecorded doses

- **Status:** in progress
- **Merge:** after testing

Picked for a build from merged Plan PR https://github.com/octadecimal/medspread/pull/29 (61c6459854dfad719dd6c302375014d662f89cb2) on Dec 23, 2026.

**Outcome** Doses from the previous clinic day with no outcome stay visible
until staff record one.

**Changes for members** Shift handoff has a section for yesterday's unrecorded
doses. Today shows one line with the count and a link to rounds for that date.

The slice covers:

- Reading the previous clinic day from the existing summaries endpoint. List
  pending and delayed doses by patient (Decision 6), including doses with no
  planned time on a day that was never generated. Leave out cancelled doses,
  archived patients, and doses received on another date.
- Links, not a dialog. Each dose links to its place on the patient's schedule,
  as corrections do, and the section links to rounds for that date, where staff
  record outcomes.
- Only the previous clinic day, whatever shift start is chosen. Older days stay
  in the patient's Week tab.
- A separate message when yesterday can't be loaded, or when some patients come
  back as "Schedule unavailable". Neither may look like nothing was missed, on
  Shift handoff or on Today.
- Leaving **Given at** empty when the dose belongs to an earlier clinic day. The
  dialog now fills in the current time of day on the earlier date, which would
  save a wrong time if nobody noticed.

Recording a dose from yesterday that was given after midnight is not possible in
the dialog today, and this slice doesn't add it.

**Verify** Component tests cover each status, a day not generated, an empty
list, a failed load, one unavailable patient, the days around both clock
changes, and the empty time field. Add a `patient-day` journey that leaves a
dose unrecorded, crosses midnight, and follows the Shift handoff link to record
it in rounds. Run the staff Today case in `visual-accessibility`, and give it a
response for the previous day.

### Slice 10: Simpler schedule actions

- **Status:** proposed
- **Depends on:** Slice 2
- **Gates:** a phone and desktop mockup of the schedule bar is approved

Slice 2 decides what the manual button does for today, so the actions can't be
combined before it merges.

**Outcome** The patient schedule offers only the actions staff still need, with
labels that say what each one does.

**Changes for members** "Preview changes", "Adjust remaining day" and "Generate
schedule" become a smaller set, and the standing sentence about planning each
day independently goes away.

The slice covers:

- Two jobs: plan again from a chosen time, and try a change before saving it.
  Creating or generating a day by hand stays for past and future dates and for
  a day the automatic run couldn't plan.
- Keeping the recovery actions for a schedule that needs review.
- Matching the README and the action names used in other messages.

**Verify** Component tests cover ready, not generated, needs review and archived
days for today, past and future dates. Update the schedule journeys in
`patient-day`, including late wake and Preview changes.

### Slice 11: Keep My Day useful during a review

- **Status:** in progress
- **Merge:** after testing

Picked for a build from merged Plan PR https://github.com/octadecimal/medspread/pull/29 (61c6459854dfad719dd6c302375014d662f89cb2) on Dec 23, 2026.

**Outcome** A patient still sees events and recorded doses while staff review
the schedule.

**Changes for members** Patients no longer lose their events when staff change
something. In place of the planned dose times they see a note that staff are
updating them.

The slice covers:

- Returning events and recorded doses whenever the patient has a day in the
  clinic's timezone (Decision 5). Return planned dose times only when the
  schedule is approved and matches the ongoing medications and window, as now.
  Recorded doses already come through. Events and planned doses don't.
- Withholding on the API, so an unreviewed time never reaches the patient's
  device. A delayed dose is still to be given, but it comes through the recorded
  doses with its planned time today. Keep it with its status and no time until
  the schedule is approved again, and don't call it "Unscheduled".
- Keeping `scheduleStatus` as `unavailable` and adding an optional reason. An
  older Android app would treat a new status as an approved schedule and say "No
  upcoming medication today."
- Showing the event card beside the note, without a "0 of 0 given" count or a
  claim that no medication is due. Slice 14 decides when an event is current.
- Leaving reminders as they are. They still need an approved schedule.

Recording a dose puts the day in review for a moment until its update is saved.
Events and recorded doses must stay in place through that.

**Verify** API tests cover a changed medication, a changed window, a pin, a day
not generated, a different timezone and no day, each with a delayed dose. They
check that no response contains a withheld time or another patient's data, and
that reminders don't change. Extend `my-day-live` with a staff change seen in a
separate patient browser, and run the My Day cases in `visual-accessibility`.

### Slice 12: Times people can read

- **Status:** in progress
- **Merge:** after testing

Picked for a build from merged Plan PR https://github.com/octadecimal/medspread/pull/29 (61c6459854dfad719dd6c302375014d662f89cb2) on Dec 23, 2026.

**Outcome** Durations and timestamps read the same way on every staff and
patient page.

**Changes for members** A late dose reads "13 h 25 min" instead of "805 min".
Times read like "Dec 23, 7:25 PM" instead of
"2026-12-23 7:25:11.417 PM -08:00".

The slice covers:

- One shared duration format in hours and minutes for Today, the daily timeline,
  rounds and My Day, which each have their own now.
- Clinic-local dates and times without seconds or a UTC offset in Shift handoff,
  Activity and the schedule and outcome dialogs. Show the offset only when the
  local time occurs twice that day.
- Keeping the exact recorded and actual times, with seconds and offset, in the
  dose record's administration history. Keep machine-readable `dateTime` values
  everywhere.
- Showing a timezone on Groups only when it differs from the clinic's. Load the
  clinic settings there for every date, and keep showing the timezone while they
  load or if they fail. Dialogs keep their timezone line, because they don't
  load the clinic settings.
- Changing display only. `schedule-review.tsx` and `what-if-schedule.tsx`
  compare the start of `clinicTimestamp` text with a date, so give them a date
  comparison before changing its format. The values that forms submit stay the
  same.

**Verify** Unit tests cover under a minute, exact hours, more than a day, both
clock changes and another year. Component tests cover Groups with matching,
different, loading and failed clinic settings. Update the others affected. Run
`patient-day`, `requests` and `visual-accessibility`.

### Slice 13: Find a patient

- **Status:** proposed
- **Gates:** a phone and desktop mockup of the Patients list is approved

**Outcome** Staff can search the Patients list, and archived patients are out of
the way.

**Changes for members** The list shows active patients first, has a search box,
and keeps archived patients in their own place.

The slice covers:

- Matching any part of a name or username in the browser, ignoring case. The
  list already loads every patient.
- Announcing the number of results, with a clear empty state.
- Keeping the search and scroll position when staff come back from a patient,
  along with the existing focus return.

**Verify** Component tests cover no match, archived-only matches, clearing the
search and returning from a patient. Extend `routing` and `staff-mobile`, and
add the list to the axe checks in `visual-accessibility`.

### Slice 14: Small corrections

- **Status:** in progress
- **Merge:** after testing

Picked for a build from merged Plan PR https://github.com/octadecimal/medspread/pull/29 (61c6459854dfad719dd6c302375014d662f89cb2) on Dec 23, 2026.

**Outcome** Three small wrong or noisy results are fixed.

**Changes for members** My Day shows an event that is happening now. Signing out
returns to the start page, so the next staff member lands on Today. The Week tab
no longer lists a patient's whole first plan as changes.

The slice covers:

- **Event in progress:** Show an event from its start to its end, labelled as
  happening now, together with the next one. Handle overlapping events and an
  event in the hour that repeats when clocks go back.
- **Sign-out:** Return to `/` after a deliberate sign-out. When a session
  expires, or someone opens a direct link before signing in, keep the page so
  they return to it. Notification links keep their destination.
- **Week:** When the day before had no medications and no events, show one line
  with the number of each instead of an "Add" line for every item.

**Verify** Component tests cover each case above. Extend `sign-in` with signing
out from a patient's Settings and in as staff, and rerun `routing` and
`my-day-live`.

### Slice 15: Change the clinic timezone

- **Status:** in progress
- **Merge:** after testing
- **Depends on:** Slice 2

Picked for a build from merged Plan PR https://github.com/octadecimal/medspread/pull/29 (61c6459854dfad719dd6c302375014d662f89cb2) on Dec 23, 2026.

It needs the automatic action from Slice 1 to tell which schedules nobody has
touched. It needs Slice 2 so they are planned again when the change is made
after the window opens.

**Outcome** A clinic can correct its timezone even though every patient has a
schedule for today.

**Changes for members** Settings accepts a timezone change when the current
schedules were made automatically and nobody has used them. Otherwise it says
how many patients have plans that block the change.

The slice covers:

- Today's rule, which blocks a change while any active patient has a plan for
  today or later in either zone. Once Slice 1 runs, that is always true.
- Treating a plan as untouched when its activity log has only automatic entries
  or none, no dose outcome or group attendance was ever recorded on it, and no
  dose from another day was received on its date (Decision 9). This includes a
  day the automatic run couldn't plan. Check attendance directly, because
  recording it adds no activity entry and doesn't change the day's version.
- In one write with the settings change, clearing the original and current
  planned times and the resume time of untouched plans, moving them to the new
  timezone, returning them to not generated and raising their version. The next
  pass plans them again. A plan whose date has already passed in the new
  timezone stays as it is.
- Handling a pass that is already running. The raised version makes it drop its
  result. Whenever a pass creates a day, it checks in the same write that the
  date is still today in the clinic's saved timezone.
- Changing nothing if any other current plan blocks the change.
- Updating the timezone sentence in README **Daily workflow**.

**Verify** API tests change the zone in both directions across a date line, and
twice within 10 minutes. Cover only untouched schedules, a day the run couldn't
plan, one recorded outcome, one attendance entry, one staff edit, and an
automatic pass that is solving or about to create a day. Check that no recorded
outcome or attendance changes and that no original time from the old timezone
remains. Extend `sign-in`, which already covers saving clinic settings.

## Considered and set aside

- **One timer at midnight.** It misses restarts, downtime over midnight and
  clock changes. The repeated check in Slice 1 covers them.
- **Generating tomorrow in advance, and letting patients see tomorrow.** A day
  copies the ongoing settings when it is created, so a later change would send
  it to staff for review. Future days also block a timezone change. Patients
  keep seeing today only. This is deferred, not refused.
- **Staff approval of each automatic schedule.** Generate schedule already saves
  a complete schedule as approved. An approval step would bring the daily chore
  back.
- **Hiding the demo buttons until the accounts exist.** Seeding on first start
  makes them work, and hiding them would change the approved sign-in page.

## Risks

- **A wrong schedule reaches every patient at once.** The run uses the same
  solver, checks and write path as the manual button, and leaves a day alone
  when it is unsure. Test a full 13-patient run before merging Slice 1.
- **An API that is down at midnight.** Until Slice 2 merges, patients whose
  window has opened need the manual button. After it merges, they get the whole
  day, and staff must record or correct every morning dose. If the API was down
  for a whole clinic day, nobody has a schedule the day before. The run then
  plans from the current time, and most patients may need staff.
- **The timezone lock.** From the merge of Slice 1 until Slice 15, a clinic with
  active patients can't change its timezone. Set the timezone before adding
  patients, and build Slice 15 soon after Slice 2.
- **New medications added to today's schedule.** When staff add a medication to
  a day that is already generated, the update can still place its doses earlier
  than the current time. The app does this today, and automatic days will make
  it more common. This plan doesn't change it, because planning every remaining
  dose from now would also move late doses that nobody has recorded.
- **Older Android apps.** An app built before Slice 1 shows the automatic
  activity entry without a title. Rebuild the APK after that merge.
- **Dependency updates.** The open update to the next major version of React
  Router has failing checks. Slices 6, 13 and 14 should assume the current
  version.
