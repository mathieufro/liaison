# Liaison

Agent-native business operating system: a kernel plus plugin apps. Bun/TypeScript monorepo: SolidJS, Vite, Kobalte and Tailwind on the web; Hono on Bun for the API; PostgreSQL with RLS through Drizzle; Redis and BullMQ; MeiliSearch; Zod schemas shared by both sides; Biome.

Not changing the code? Setting up Liaison for a company: `.claude/skills/setup-liaison/SKILL.md`. An app for one org over the remote CLI or MCP: `.claude/skills/building-an-org-app/SKILL.md`; an app in a fork: `.claude/skills/creating-an-app/SKILL.md`.

## Where things are
- `apps/web/` (frontend) and `apps/api/` (backend), each with its own `CLAUDE.md`; `packages/shared/` (shared types, schemas); `packages/app-sdk/` (public plugin SDK); `bundled-apps/` (first-party apps); `app-catalog/` (built `.liaisonapp` tarballs baked into the image); `scripts/` (test runner, seeds, guards).
- Detail: `docs/conventions.md`, `docs/backend-overview.md`, `docs/frontend-overview.md`, `docs/testing.md`, `docs/app-development.md`. The contributor rules in full: `CONTRIBUTING.md`.

## Tests and checks
- Read `.claude/skills/run-tests/SKILL.md` before the first test run. Suites run as `bun run test:*`, one file as `bun run scripts/test-run.ts <suite> --file <path>`, a change's suites as `bun run test:gate` (`.claude/test-map.ts`).
- Locally run only the tests your change touches, `bun run typecheck:changed` (only the projects whose program holds a file changed since the merge base with `origin/main`, committed, staged, unstaged or untracked; a package.json, lockfile or tsconfig change checks all), Biome and the guards the test map names. Never a whole suite or a full `tsc`: every suite runs nightly on `main`.
- Never reset a shared database (`liaison_dev`, `liaison_test`) by hand; test runs use their own namespace (`LIAISON_TEST_NS`).
- A new test file in a suite that lists its files goes in a file of its own under `scripts/test-suites.d/<suite>/`.

## Landing a change
- Only through a pull request against `main`. The pre-push hook refuses a push to `main`; never `--no-verify`. The checks to run first: `docs/testing.md`, "The `ci` workflow, landing and the nightly run".
- Files that concurrent PRs collide on take one file per entry (French strings, docs claims, test routing). Renumber only your own unmerged migration. Details: `CONTRIBUTING.md`.

## Docs are part of done
- A change users, admins, self-hosters or app developers can see updates its page under `docs/` in the same PR: `.claude/docs-map.ts` names the pages for each code path; a new app or module gets a page and a map entry (or a `DOCS_EXEMPT` reason).
- Every claim has a source line under `docs/.sources/`; never edit or commit regenerated `docs/reference/` pages in a feature PR. `bun run check:docs --base origin/main` must pass; a change with no visible effect puts `Docs-skip: <reason>` in the PR body. How to write pages: `CONTRIBUTING.md`.

## Conventions
- Dependencies at their latest stable version, pinned with `^` to the latest major.
- API envelope: `{ data, meta? }` or `{ error: { message, code? } }`. Events are queued with `tx.queueEvent()` inside the transaction; ephemeral ones (typing, presence) go through `broadcastEphemeral()`. Event shape: `docs/backend-overview.md`.
- App scopes are `app:resource:action`; granting a prefix grants every child action.

## Apps
- Bundled apps import only `@liaison/app-sdk`, never `apps/api` or `apps/web` internals (`scripts/check-bundled-app-purity.ts`). Build one with `scripts/build-bundled-app.sh <name>`.
- Any change to a bundled app's package bumps `version` in its `app.manifest.json` (the UI bundle is cached forever per version); `bun run check:bundled-app-version --base origin/main` decides. A fix is verified by its new version being active, not by the file on the server.
- After a manifest edit, run `apps/api/src/modules/apps/bundled-manifests-valid.test.ts`: an invalid manifest installs but never registers.
- Core or sandboxed is decided by `apps/api/src/modules/apps/core/registry.ts`, never by a manifest. Gated-tool summarizers: a core app exports them from `handlers.ts` or `summarizers.ts`; a sandboxed app defines them in its handler bundle.
