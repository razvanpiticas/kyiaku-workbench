## Wiki Maintenance

- When subsystem boundaries, shared directories or root configuration change, update `.docs/wiki/system-wide/structure.md` and the structure guide of each affected subsystem.
- When a subsystem, external integration or communication pattern changes, update `.docs/wiki/system-wide/architecture.md`.
- When the test framework, runner, mocking strategy or coverage policy changes, update `.docs/wiki/system-wide/testing.md`.

## Linear Git history

**Always keep Git history linear. Never create merge commits.**

- Fetch the latest remote changes before pushing. If the branch has diverged, rebase local commits onto the updated upstream and resolve any conflicts.
- Use `git pull --ff-only` for fast-forward updates. Integrate branches by fast-forward, rebase or squash.
- Before pushing, verify that the outgoing commits contain no merges. If the remote advances, fetch and rebase again. Never force-push without explicit approval.

## Development loop: fast, always

**A change is seen in seconds and checked in minutes. Never build installers, stand up images or run whole suites to check a change.**

| Step | Command | What it does |
| --- | --- | --- |
| 1. See it | `pnpm dev --fake` | Workbench with the fake sites, agents and computer from `tests/fixtures` (`tests/fixtures/dev-world.ts`), sample data, and no request reaching the internet. A window change shows in under a second and keeps the screen's state; a preload change reloads the window (1–3 s); a main-process change rebuilds and restarts Electron (5–9 s). |
| | `pnpm dev` | The same with the real sites and agents, in its own profile folder `.dev/profile` (ignored by git). |
| 2. Check it | `pnpm exec playwright-cli attach --cdp=http://127.0.0.1:9333` | The dev window keeps debugging port 9333 open, in dev mode only. Click and read the changed screen there. |
| | `pnpm test:e2e:dev <spec>` | Runs one e2e spec against the running dev build, without a build first. |
| 3. Unit tests while working | `pnpm test:watch` | Vitest reruns the related tests on every save. |
| 4. Before a commit | `pnpm test:affected [base] [--list] [--workers n]` | Type-check, lint, the related unit tests, and only the e2e, native and live specs that the changed files map to. `base` defaults to the merge base with `main`. `--list` shows the selection without running it. `--workers n` sets the e2e workers. |
| | `pnpm test:e2e` | Builds, then runs every e2e spec. Not a routine step: only when the selection says so. |

- **The test map decides what runs.** e2e, native and live tests start the whole app and import none of its code, so a committed map of source paths to specs selects them. Every new source file or spec must be in the map; a test fails otherwise. An unknown path, a root config, the lockfile or shared code selects everything, on purpose.
- **Whole suites run only when the selection says so,** never as a routine step and never twice for the same commit.
- **Releases and any future CI** run `pnpm test:affected <last release tag>`, not everything.
- **Independent parts run at the same time:** Windows, the Linux container and the live sites. The Linux image reuses its installed packages; only a change to the manifests or the lockfile reinstalls.
- **Agents verifying work** follow the same loop: look in the dev window first, then the affected tests. One agent's work is not checked again by rerunning every suite.
- **The release build contains no dev mode:** no dev server, no debugging port, no fake world. `packaging/dev-mode.test.ts` proves it; keep it passing.
- Don't run `pnpm build` while `pnpm dev` runs: it replaces the dev build until the next save.
- Full description: `.docs/wiki/system-wide/testing.md`, section "The Development Loop".
