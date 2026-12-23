# Kyiaku Workbench

## Linear Git history

**Always keep Git history linear. Never create merge commits.**

- Fetch the latest remote changes before pushing. If the branch has diverged, rebase local commits onto the updated upstream and resolve any conflicts.
- Use `git pull --ff-only` for fast-forward updates. Integrate branches by fast-forward, rebase or squash.
- Before pushing, verify that the outgoing commits contain no merges. If the remote advances, fetch and rebase again. Never force-push without explicit approval.

## Releasing

**A push to `dev` publishes Workbench Dev; fast-forwarding `main` to `dev` publishes production.** Every push of either branch makes a release, so push only what should ship. Steps, versions and what to do when a run fails: [README, Releasing](README.md#releasing).

## CI is never the debug loop

**A failing CI run is fixed on this machine in minutes, never by pushing and waiting for another run.**

- Read the failed run's log once (`gh run view <id> --log-failed`) and list every failing spec in it.
- Reproduce each failing spec locally with that one spec: `pnpm test:e2e:dev <spec>` or `pnpm test:e2e <spec>` on Windows, `pnpm test:native <spec>`, or `tests/native/linux/run.sh <spec>` in the container.
- Fix it and see that one spec pass locally. Then push, once, with every known failure fixed.
- A spec that fails only on the CI runner gets its own small job or `workflow_dispatch` input that runs just that spec. It is never debugged by rerunning the whole selection.
- Never push a guess to see whether CI agrees. Never fix one failure per run.

## Tests

**Run only the tests that a change can break. A test that is slow is a fault, and it is fixed at its cause.**

- **One unit test file:** `pnpm exec vitest run <file>`. **One spec:** `pnpm test:e2e:dev <name>.spec` while `pnpm dev` runs, or `pnpm build && pnpm exec playwright test --project=e2e <name>.spec`, with `-g "<words of the title>"` for one test. The specs in `ALONE` of `tests/affected/map.ts` need `--project=e2e-alone`. `pnpm test:affected --list` names what a change can break. When a shared file selects everything, run the related specs by name.
- **A release runs the selection since the last release, once.** The whole suite runs from time to time. Neither ever checks a single fix.
- **Find nothing through the pipeline.** Reproduce a failure on this machine or in the container, fix it, see that one test pass, and push all fixes together.
- **Prove a rule at the cheapest level, once:** a plain rule in a unit test without a process, a window or a server. An e2e spec proves a path through the window. A native spec proves only what the package or the system does, and a live spec only what the real site does. No second test of the same rule in another layer.
- **Native specs take the packaged program with `place()`.** Only the installer's own specs run the installer. They start programs with the functions of `tests/native/windows.ts` and `opened.ts`, which keep PowerShell's start fast.
- **No fixed sleeps, and no waiting out a long limit.** Wait for the state. `shorten()` in `tests/e2e/workbench.ts` cuts one limit of the running program, and unit tests use fake timers.
- **Map every new source file and spec** in `tests/affected/map.ts` as narrowly as is true.
- **The measured times stand in** `.docs/wiki/system-wide/testing.md`, section "Measured Times". A change that makes the whole suite clearly slower is fixed before it is committed.
- `tests/affected/affected.test.ts` fails when another spec runs the installer, or when an e2e test waits a fixed time of more than 1.5 seconds.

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
