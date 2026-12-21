# Kyiaku Workbench

## Linear Git history

**Always keep Git history linear. Never create merge commits.**

- Fetch the latest remote changes before pushing. If the branch has diverged, rebase local commits onto the updated upstream and resolve any conflicts.
- Use `git pull --ff-only` for fast-forward updates. Integrate branches by fast-forward, rebase or squash.
- Before pushing, verify that the outgoing commits contain no merges. If the remote advances, fetch and rebase again. Never force-push without explicit approval.

## Development loop: fast, always

**A change is seen in seconds and checked in minutes. Never build installers, stand up images or run whole suites to check a change.**

| Step | Command | What it does |
| --- | --- | --- |
| 1. See it | `pnpm dev --fake` | Workbench with the fake sites, agents and computer from `tests/fixtures`. Window code hot-reloads on save; main process and preload rebuild and restart by themselves. |
| | `pnpm dev` | The same with the real sites and agents, in a profile folder of its own. |
| 2. Check it | Playwright or playwright-cli attached to the running dev window | The dev window keeps a debugging port open, in dev mode only. Click and read the changed screen there. |
| 3. Unit tests while working | `pnpm test:watch` | Vitest reruns the related tests on every save. |
| 4. Before a commit | `pnpm test:affected [base]` | Type-check, lint, the related unit tests, and only the e2e, native and live specs that the changed files map to. `base` defaults to the merge base with `main`. Add the list flag to see the selection without running it. |

- **The test map decides what runs.** e2e, native and live tests start the whole app and import none of its code, so a committed map of source paths to specs selects them. Every new source file or spec must be in the map; a test fails otherwise. An unknown path, a root config, the lockfile or shared code selects everything, on purpose.
- **Whole suites run only when the selection says so,** never as a routine step and never twice for the same commit.
- **Releases and any future CI** run `pnpm test:affected <last release tag>`, not everything.
- **Independent parts run at the same time:** Windows, the Linux container and the live sites. The Linux image reuses its installed packages; only a change to the manifests or the lockfile reinstalls.
- **Agents verifying work** follow the same loop: look in the dev window first, then the affected tests. One agent's work is not checked again by rerunning every suite.
- Full description: `.docs/wiki/system-wide/testing.md`.
