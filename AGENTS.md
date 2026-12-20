# Medspread contributor guide

## Plans

Read the [planning index](docs/plans.md) first, then only the plans relevant to the task and their dependencies. From the repository root, run `npm run upshot -- plans check` to validate the index and plans. Use `npm run upshot -- plans status redesign` to see slice state for the redesign plan and `npm run upshot -- plans ready` to see which slices can start. The root `package.json` script pins the CLI for contributors and CI. It runs before installing project dependencies and requires npm 11 or newer.

## Development checks

Use Node.js 24.15 or newer in the 24.x line. Install with `npm ci --strict-peer-deps`. Before pushing implementation changes, run `npm run lint`, `npm run typecheck`, `npm run test:api`, `npm run test:web`, and `npm run build`. Use the [README checks](README.md#checks) for runtime smoke and browser commands. Run the API smoke tests for runtime changes and the affected Playwright specs for browser changes. Playwright uses isolated loopback servers with an in-memory database. Use the [Android instructions](README.md#android-development) for changes to the APK or native integration.

## Previews and shared files

For UI or runtime changes, start `npm run dev:api` and `npm run dev:web` from the feature worktree before opening or updating the pull request. Follow [local setup](README.md#local-setup) to use a separate SQLite path via `MEDSPREAD_DATABASE` and free loopback ports. If you override the API port, use the same `MEDSPREAD_API_PORT` for both processes. Use only fictional records. Check the web page and `/api/health`, then keep the preview running during CI and share its URL with a short test checklist.

When serving Medspread from the `master` branch, use [http://127.0.0.1:4455](http://127.0.0.1:4455) for the frontend. Start Vite with `npm run dev --workspace @medspread/web -- --port 4455 --strictPort`.

Coordinate slice order if changes touch the same shared files, particularly `packages/contracts/src/index.ts`, `apps/api/src/database/data-source.ts` and its migrations, `apps/web/src/styles.css`, or `package-lock.json`.

## Pull requests

Use Conventional Commits. Complete the applicable review and verify the aggregate `ci` check and any other host-required checks on the current pull request head. Ordinarily, merge after the required hands-on testing and explicit approval for that revision. If the user explicitly authorizes merge on green, merge the covered work once reviews and checks pass without a second manual testing or approval pause. Follow GitHub's branch rules and use a head guard such as `gh pr merge --match-head-commit <verified-head-sha>`. Deployment requires separate authorization.
