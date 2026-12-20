# Medspread redesign — implementation brief (study r3)

Status: **direction approved by the owner.** Ready for planning.

The visual source of truth is the interactive [`index.html`](index.html) mockup in this folder. It has ten tabs
(Direction, Staff · Today, Staff · Patient day, Patient · My Day, Patterns, Staff · Rounds (phone), Staff · Week, Staff · Preview changes, Patient · Requests, Sign in).
Open it in a browser. It references Google Fonts. The copies linked from the plan work offline.
Copy token and component values directly from the `<style>` block. All data is fictional and the clock is frozen at 1:12 PM.

## Goal

Restyle and restructure the key pages of `apps/web` so the day is visible at a glance, the next action is obvious,
and everything else is quiet. This is a presentation change. It must not change the API, contracts, routes, or what
any control does.

## What is wrong today

1. **Inverted hierarchy.** `h2` is `.875rem` while body text is 18px, so section titles are smaller than their
   content. Every card, button and nav link has the same border and weight.
2. **The schedule is shown twice.** `Daily timeline` and `Dose checklist` list the same doses side by side, and
   "Pending" is printed on every row of both.
3. **Default states are as loud as exceptions.** "Pending", "Scheduled" and "No schedule yet" appear on almost every
   row, so late doses do not stand out.
4. **Actions ignore time.** A 9:00 PM dose shows the same solid `Given` button at 6:00 AM as a dose that is late.
5. **"Needs attention" is a flat list** that mixes late doses with missing schedules, in alphabetical order.
6. **Narrow canvas.** Staff pages sit in a 960px column; Today has no link in the desktop nav except the logo.
7. **My Day's hero can be stale.** "Next Medication" shows the first unrecorded dose even when its time has passed.

## Design system

Add tokens as CSS custom properties in `apps/web/src/styles.css` (Tailwind v4 `@theme` is fine) and replace the
hard-coded hex values and `slate-*`/`blue-*` utilities with them.

| Role | Token | Value |
| --- | --- | --- |
| Page background | `--paper` | `#f6f3ec` |
| Cards | `--surface` | `#fff` |
| Hairlines / control borders | `--line` / `--line-strong` | `#e7e2d7` / `#d2ccbe` |
| Text / secondary / tertiary | `--ink` / `--ink-2` / `--ink-3` | `#18211f` / `#4a5754` / `#6b7774` |
| Primary, given, complete | `--pine-600` (hover `--pine-700`, tints `--pine-50/100/200`) | `#0f5f53` |
| Past planned time, needs attention | `--ember-500` (text `--ember-700`, tints `--ember-50/100/200`) | `#d9621b` |
| Missed | `--rose-700` on `--rose-100` | `#9b1c3f` |
| Refused | `--plum-700` on `--plum-100` | `#5b3a78` |
| Events, neutral info ("Sent") | `--sky-700` on `--sky-100` | `#35507d` |

- **Type.** UI in Figtree (400/500/600/700). Fraunces 500 only for page titles, patient names and large times.
  Self-host both (for example `@fontsource-variable/figtree` and `@fontsource-variable/fraunces`); the app also ships
  in a Capacitor shell, so do not load fonts from a CDN. Use `font-variant-numeric: tabular-nums` on every time and
  count.
- **Text size.** Keep the `data-text-size` preference working: express sizes in rem. The mockup is drawn at a 16px
  root for staff: staff default becomes 100%, patients keep 112.5%.
- **Shape.** Radius 8 / 12 / 18px (controls / notices / cards) and full pills for chips. Cards get a 1px `--line`
  border plus `--shadow-1`.
- **Buttons.** One solid `--pine-600` primary per view. Secondary is white with a `--line-strong` border. Ghost has
  no border. Icon buttons are 32px with a hover fill. Nav links and tabs are text with a 2px pine underline for the
  current item; they no longer look like buttons.
- **Status chips.** Dot + label. Show a chip only for a non-default state. `pending` gets no chip.
- **Focus.** Keep a visible 2px focus ring (`--pine-500`) on every interactive element.

## Shared components

**Day timeline** (`.tl` in the mockup). One vertical rail used by the staff schedule and by My Day.
Rows are time · node · body · actions. Node: pine check = given, ember = past planned time, rose = missed,
plum = refused, hollow = upcoming, small sky square = event. A "Now · h:mm" row separates past from future on the
current clinic day only. The rail is pine-tinted above now.

**Day spread** (`.spread`). A horizontal ribbon across the medication window with one dot per dose at its planned
time, coloured by status, bands for events, and a dashed now-line. Clinic version stacks dots per time slot;
single-patient version has one row. Give it a text alternative (`role="img"` with an `aria-label` summary); it
repeats information that is already on the page.

## Pages

### Staff shell — `App.tsx` (`StaffApp`)

- Content width 1200px. Top bar 60px: logo mark + wordmark, nav, clinic-time chip, account menu.
- Add **Today** as the first nav item (currently only the logo links to `/`). Requests shows a count badge when
  requests are waiting.
- The mobile bottom bar (`.staff-navigation`) and More page keep their structure; restyle to match the patient tab
  bar in the mockup.

### Staff · Today — `Today.tsx`, `StaffRequests` (dashboard)

- Header: serif `Today`, date and patient count beneath, actions right. `Medication rounds` is the primary button;
  `Groups` and `Shift handoff` are secondary; `Refresh` becomes an icon button with the same accessible name.
- **Clinic day card:** three figures (doses past planned time, given / total, next round time and size) and the
  clinic day spread. All of it derives from the `PatientDaySummary[]` the page already loads; no new endpoint.
- **Needs attention:** order by severity — past planned time, then delayed/missed/refused, then schedule states.
  Patients with late doses render expanded with each dose and a `Record` link (the existing dose-heading deep
  link). A footer line counts patients with nothing outstanding.
- **Coming up:** grouped under the planned time with a relative "in 1 h 48 min".
- **My requests** moves to the right-hand rail.

### Staff · Patient schedule — `days/patient-day.tsx`, `timeline.tsx`, `dose-checklist.tsx`, `day-settings.tsx`, `patients/Patients.tsx`

- Header: initials avatar, serif name, username and medication window as meta. The date control becomes one stepper:
  previous · date (opens the existing date input) · next. Jumping to today stays available.
- Section tabs become underline tabs.
- Schedule status becomes one slim bar: icon, state, sentence, actions right. **When the state is "Schedule ready",
  `Generate schedule` is a secondary button**; it is primary only when there is no generated schedule.
- **Main change: merge `Daily timeline` and `Dose checklist` into the single day timeline.** Each dose row carries
  what the checklist row carries now: name, dose number, strength and instructions, planned time, status, the
  Given / Missed / Refused actions, View record, Correct, and Pin time. Events sit on the same rail.
  - Past planned time and still outstanding: ember row, solid `Given`.
  - Future: the same three actions as a quiet segmented control.
  - Given: a "Given at h:mm" chip with View record and Correct.
  - Timing conflicts keep their existing marker, focus target and actions; restyle with the ember row treatment.
- Right rail (340px): next planned dose card, progress ring with counts, single-patient day spread, and a short
  facts list. Below 1000px the rail stacks under the timeline and row actions wrap under the row body.

### Patient · My Day — `MyDay.tsx`, `App.tsx` (`PatientApp`)

- Hero card: the next dose **still ahead**, time first. If none remain, say so. `Next Event` becomes a compact row
  beneath it.
- Today's schedule uses the shared timeline, read-only. Drop the "Scheduled" tag. Given rows show
  "Given at h:mm". An outstanding dose past its time shows an ember note.
- Bottom tab bar: three equal labelled items (My Day, Requests, Settings) on phones; the masthead keeps only the
  logo and an account control.

### Sign in — `SignIn.tsx`

- Two panels from 1000px up: pine brand panel with the day spread, form on paper. One panel below that.
- `Login as Demo Staff` / `Login as Demo Patient` keep their labels and become two tiles under a "Try the demo"
  divider, shown under the same condition as today.

## Constraints

- No changes to `apps/api` or `packages/contracts`.
- Keep every accessible name, role, heading text, focus-management target and `aria-live` region that the tests
  and the notification deep links rely on. Where the merge removes a heading ("Dose checklist"), update the tests
  deliberately and keep the dose heading ids (`doseHeadingId`) that Today links to.
- Touch targets stay at least 44px on coarse pointers.
- Text contrast at least 4.5:1; never signal status by colour alone (node shape, icon or label accompanies it).
- Respect `prefers-reduced-motion`. The design needs no animation.

## Extending to pages that are not drawn

The **Patterns** and **Staff · Rounds (phone)** tabs are the reference for everything else. Week, Preview changes
(with the timing-conflict state) and patient Requests have their own tabs: build those from the mockup directly. Map each remaining page
to a pattern; do not invent new components or colours.

| Page | Pattern |
| --- | --- |
| Patients list (`patients/Patients.tsx`) | "List of people": row link, mini day spread, given count, exception chip only |
| Medications, Events catalogs (`catalog/*`) | "List of things" rows; editors use the "Form" pattern |
| Patient Medications / Events / Settings tabs, Clinic settings, Password, Notifications | "Form" pattern inside cards, one primary button per form |
| Record / correct outcome, pin time, history (`days/administration-dialog.tsx`, `day-dialog.tsx`) | "Dialog" pattern: recap block, fields, footer with one primary |
| Medication rounds, Groups, Shift handoff | Time-grouped worklist from the Rounds tab and "Coming up" |
| Requests (staff and patient) | Request cards from Today's "My requests"; tabs as underline tabs |
| Patient Week (`patients/PatientWeek.tsx`) | Drawn: one day spread per day on a shared clock; the selected day expands to events and outcomes |
| Patient Activity | Request-card rows, read-only, grouped under a date heading |
| Preview changes / what-if (`days/what-if-schedule.tsx`), schedule review and conflicts (`schedule-review.tsx`, `schedule-problems.tsx`) | Drawn: stacked current / proposed spreads, change rows, ember status bar and conflict row |
| Patient Requests (`requests/PatientRequests.tsx`) | Drawn: type tiles, one composer card, history as a status feed |
| Loading, empty, error, toast | "Feedback" block on the Patterns tab |

Rules when a case is not covered:

1. Reuse the nearest pattern and keep its spacing; never add a new colour, radius, shadow or font size.
2. A view has at most one solid pine button. Destructive actions are ghost buttons with rose text and a confirm step.
3. Show a chip only for a non-default state.
4. Any list of things that happen at a time uses the timeline or the time-group heading, not a plain table.
5. On coarse pointers, primary row actions are full-width and at least 44px tall; dialogs become bottom sheets.

## Decisions (owner approved r1 on 2026-12-19: "Absolutely love it… I am good with all your suggestions.")

1. Direction approved: palette, serif titles, day spread.
2. **Merge timeline and checklist** into the single day timeline.
3. **Staff default text size drops to 100%**; patients stay at 112.5%. The small / default / large preference keeps
   working for both.
4. Details the mockup invented, resolved by default (owner may override):
   - Lateness ("42 min"): keep; compute from planned time and the clinic clock.
   - "Schedule · generated 5:48 AM": show only if the day already carries that timestamp; otherwise omit the row.
   - "Outcomes to review today" caption: keep as the caption for rows with missed or refused doses.
   - Sign-in tagline "Every dose, in its place.": keep.
   - My Day hero shows the next dose still ahead; a past unrecorded dose reads "Not recorded yet — check in with staff".
