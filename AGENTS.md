# Medspread contributor guide

## Repository map

- [Web](apps/web) is the React staff and patient app. Its [Playwright suite](apps/web/e2e) covers browser journeys.
- [API](apps/api) is the NestJS service. It owns authorization, scheduling, clinical writes, and SQLite persistence.
- [Contracts](packages/contracts/src/index.ts) defines shared API types. Keep server validation and client callers in sync when changing a contract.
- [Android](android) packages the web app through [Capacitor](capacitor.config.ts) and provides native notifications and server selection.

## Plans

Start development work with `upshot:upshot-start`. Read the [planning index](docs/plans.md), then the plans relevant to the task and their dependencies. From the repository root, run `npm run upshot -- plans check` to validate the index and plans. Use `npm run upshot -- plans status redesign` to see redesign slice state and `npm run upshot -- plans ready` to find ready slices. The root `package.json` pins the CLI. It runs before installing project dependencies and requires npm 11 or newer.

Give each slice one owner for integration, verification, and delivery through current-head CI. Coordinate edits to shared files, especially the contracts, [data source and migrations](apps/api/src/database), [shared styles](apps/web/src/styles.css), and lockfile. Carry approvals forward and resolve routine issues within the authorized scope. Escalate decisions that need the owner and state what remains at handoff.

## Implementation

- Write strict TypeScript with `strict`, `noUncheckedIndexedAccess`, and `exactOptionalPropertyTypes`. Follow the type-aware ESLint rules, including those for unhandled and misused promises. Validate untrusted input at the boundary with the existing [API validation helpers](apps/api/src/validation.ts) and Zod. Keep assertions and suppressions out of input handling.
- Keep HTTP controllers, domain behavior, persistence, and presentation in their existing layers. Use the simplest complete design. Keep React state and subscriptions near their consumers, derive values from existing state, and clean up effects and listeners. Make small, verifiable cleanups in the files you touch.
- Use the clinic's calendar date and timezone for patient days. Use the existing [schedule time helpers](apps/api/src/scheduling/schedule-time.ts) for conversions and elapsed intervals. Preserve both occurrences in a fall-back overlap and handle nonexistent times in a spring-forward gap. Check midnight and DST cases on changes to time handling.
- Preserve historical medication details and original administration records. Use the existing correction flow and plan only outstanding doses when reworking an existing schedule. Verify that unchanged doses and unrelated medications retain their records and planned times.
- Reuse [version checks and mutation receipts](apps/api/src/database/versioned-write.ts) for the records they protect. Preserve conflicts and drafts when two staff members edit the same record. Keep related writes atomic and retries safe.
- Enforce staff and patient permissions and patient ownership on the API. Keep patient-facing responses, events, and notifications scoped to the relevant account. Check both roles when changing shared flows.
- Use semantic controls and visible focus, keyboard navigation, accessible names, and status announcements. Check touch layouts and text scaling. Keep web changes compatible with the Android WebView and retain the native navigation, API routing, and notification behavior.
- Register new schema changes as migrations and preserve shipped migration identities. Verify affected upgrade paths against data created by the previous schema. See [Database backup and recovery](docs/recovery.md).

## Approved mockups

An approved mockup is the visual specification at every width and state it shows. Preserve its layout, spacing, typography, color, controls, and copy. Link the approved revision from the corresponding plan or PR. Before opening the PR, compare paired screenshots of the mockup and implementation at matching desktop and phone widths and states. Include the pairs in the PR and fix visible deviations or get approval for them.

Ask the owner to resolve conflicts between an approved mockup and a plan or existing behavior.

## Development checks

Follow [local setup](README.md#local-setup) for Node and dependency installation. Before pushing implementation changes, run lint, type checking, API and web tests, and the build. Run the affected slow checks only, such as API smoke for runtime changes or the relevant Playwright specs for browser changes. CI runs the full Playwright suite, including accessibility and visual regression. See the [README checks](README.md#checks) for commands and the [Android instructions](README.md#android-development) for APK or native integration changes.

## Previews

For UI or runtime changes, start `npm run dev:api` and `npm run dev:web` from the feature worktree before opening or updating the pull request. Use a separate SQLite path via `MEDSPREAD_DATABASE` and dedicated loopback ports. Set the same `MEDSPREAD_API_PORT` for both processes when overriding the API port. Use only fictional records. Check the web page and `/api/health`, keep the preview running through CI, and share clickable local and tailnet preview links with a short checklist of expected results.

When serving Medspread from the `master` branch, use [http://127.0.0.1:4455](http://127.0.0.1:4455) for the frontend. Start Vite with `npm run dev --workspace @medspread/web -- --port 4455 --strictPort`.

Record the preview processes and verify ownership before stopping them. Preserve existing services and operator data. Close any desktop app instance launched solely for automated testing as soon as its check finishes. Remove the tailnet share when its preview stops.

Use the trusted demo relay when available. It rewrites `Host` and `Origin` for the loopback API, so share only fictional data through it. Keep credentials, operator data, local preview files and URLs out of Git.

## Pull requests

GitHub protects `master` with a pull request and passing aggregate `ci` check, including for administrators. Force pushes and deletion are blocked.

Use Conventional Commits. Keep existing exact npm pins and full GitHub Actions commit digests when reviewing dependency updates. Complete the applicable review and verify `ci` and any other host-required checks on the current PR head.

Never attribute commits, pull requests, reviews, or comments to an AI tool or provider. Omit AI co-author trailers, generated footers, signatures, and email addresses.

Ordinarily, merge after hands-on testing and explicit approval of the tested revision. If the user explicitly authorizes merge on green, merge the covered work once reviews and checks pass. After a conflict-free base-only update, carry testing and approval forward only if the PR diff is unchanged and the base changes leave the tested behavior intact. Record the tested and green SHAs and use a head guard such as `gh pr merge --match-head-commit <verified-head-sha>`. Deployment requires separate authorization.
