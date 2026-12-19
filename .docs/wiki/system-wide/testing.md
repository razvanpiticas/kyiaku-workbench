# Testing

## Test Framework

| Command | Runs |
| --- | --- |
| `pnpm type-check`, `pnpm lint` | Strict TypeScript, style and import boundaries |
| `pnpm test` | Vitest: unit tests and the shared agent adapter suite |
| `pnpm test:e2e` | Builds, then drives the app with Playwright |
| `pnpm test:native agents` | Runs copies of the real agents against the fake products, see [Test Structure](#test-structure) |
| Playwright project `live` | Drives the app on the live product sites with their test logins, see [Test Structure](#test-structure) |
| `pnpm package` then `pnpm test:native` | Installs, opens and removes the signed Windows test package, and runs its helper |

The [Focus mock](../../../.impeccable/mocks/approved/workbench/source/README.md) has its own checks.

## Test File Organization

- `*.test.ts` beside the source covers one module. A test gets 30 seconds, because many start real programs.
- `tests/contracts/` runs the same suite against every adapter.
- `tests/e2e/` uses the built app. Test names start with the scenario number from [KWB-5](https://fuseki.dev/dashboard/items/KWB-5).
- `tests/live/` signs in to the real sites and agent servers. `agents.spec.ts` uses an agent's session. Both that and `sites.spec.ts` only read. `focus.spec.ts` creates and edits two Fuseki items titled "KWB-5 test" in a test project for each agent, and names them in its annotations. Agents can't delete, so the items stay.
- `tests/native/` uses real packages. Files ending in `.linux.spec.ts` run only in the container.

## Test Structure

Real publisher downloads and installations run only in the container. It also runs the end-to-end tests on Linux, reads every supported shell and opens sessions with the real agents:

```sh
docker build -t workbench-linux -f tests/native/linux/Dockerfile .
docker run --rm --security-opt seccomp=unconfined --shm-size=1g workbench-linux sh tests/native/linux/run.sh
```

The seccomp option lets Chromium build its own sandbox. Never start the app with `--no-sandbox`. `tests/native/linux/rpm.sh` checks the rpm on Fedora.

The live tests read `MENTAT_UI_USERNAME`, `MENTAT_UI_PASSWORD` and the same pair for `FUSEKI` and `BENEVOX`. Load them from a file, so no value reaches a command line:

```sh
pnpm build
node --env-file=.fuseki/.env node_modules/@playwright/test/cli.js test --project=live
```

Real agents run from copies that two variables name. Without them the native test is skipped and the live test uses a small client instead:

```sh
WORKBENCH_REAL_CODEX=<copy of codex.exe> WORKBENCH_REAL_CLAUDE=<copy of claude.exe> pnpm test:native agents
```

The live tests need Microsoft Edge, which plays the member's own browser with an empty profile. Every request of a site to its services that isn't a read is stopped, and the test fails if one was sent. Fill a login only with `signInWith`, because Playwright prints the values of a failed step. Hide the account with `hideAccount` before a picture.

## Mocking

- Fakes live under `tests/`. The app has no test switch.
- `servePublishers` in `tests/e2e/workbench.ts` answers requests inside one Electron session. An address without an answer fails like a lost connection. End-to-end tests start the app with a dead proxy, so none of them reaches a live site.
- `ProductRealm` in `tests/fixtures/product-realm.ts` stands in for a product's site, sign-in realm and agent server. Its `records` have their own pages, which draw `data-entity` a moment after they loaded. A record with a `project` is missing in every other one. Its `member`, `agent`, `broken`, `routines` and `brokenTool` fields choose what the product answers. Its agent server speaks an older version of the protocol than the live ones, so `packages/products/src/routines.test.ts` covers the newer answers. It keeps no cookies: after Workbench deleted a session, set `member` to `signedOut`. `slow` of `RealmServer` delays an answer whose request already took effect. The `products` fixture connects it to the app and can cut the connection.
- `Startup` in `tests/fixtures/startup.ts` reads the real startup entries and helper processes of one test. It finds them by the test's own data folder and removes them afterwards.
- `tests/fixtures/fake-agent.mjs` stands in for the agent commands, their sign-in and their interactive session, and records every call. It starts the session's tool server with the settings it was given, like the real agent. `ask` of `Computer` uses a tool through it.
- `tests/fixtures/real-agent.mjs` runs a real agent without an account. Codex calls tools without its model. A local server plays the model of Claude Code and asks for the tool that the test names. The lists of tool servers and plugins come from the real program too.
- `FakeAgent` in `tests/fixtures/computer.ts` lists its faults: slow, silent or missing `app-server`, and a background program that holds the output.

## Fixtures and Factories

`Computer` in `tests/fixtures/computer.ts` is a throwaway member account with its own home, profiles, app data and PATH. Never run a test against the real `~/.claude` or `~/.codex`.

## Coverage

- A successful installation is proven only in the container. The Windows and macOS signature checks of a finished download have no end-to-end run.
- A revoked membership and a refused agent are proven only with `ProductRealm`. The test logins can't lose their access. The live test replaces Mentat's membership answer to prove that the real site then asks for a new sign-in.
- Error pages are proven only with `ProductRealm`.
- The test login gets no tool that changes a Mentat entry. Showing a Mentat change by itself is proven with `ProductRealm`, and its record and outline on the live site with `show`.
- The container has no keyring, so agent access is proven on Windows. The container proves that nothing is connected without one.
- A completed provider sign-in and a conversation with a real model have never run, because no test account exists. The container opens real sessions with a token and a key that were never tried.
- macOS is untested. Its removal code has unit tests with fakes, and only the text of its LaunchAgent is checked.
- No test signs out or restarts the computer. Windows runs the registered logon task with `schtasks /Run`. The container runs the autostart entry with `dex`.
- Real routines of both products are read by the live test. A row that is on comes only from a message the test sends, because nothing can choose a computer yet.
- The mock's `check.mjs` verifies the two panes, product tabs, connection to the matching record, sample states, review decisions and offline launch.

## Test Types

Windows native tests read and press real windows through `tests/native/window.ps1`. They need a signed-in desktop.

## Common Patterns

- `expectLine` in `tests/e2e/line.ts` compares both halves of the line with the record and reads their colour from the page itself.
- Mentat draws an entry only after `PUT /me/selection` went through. A test that stops this request sees an empty page.
- Fuseki takes two new items with the same title for one repeated request. Give the second its title with an update.
- Never run an installed agent from a test, even with an isolated profile. Claude Code updates the program it was started from, and stopping it in the middle leaves the member without the command. Copy the program and set `DISABLE_AUTOUPDATER=1`.
- `claude mcp list` starts the programs of a profile when its folder is trusted. Read `claude plugin list --json` and the profile file instead.
- Never press Enter in a new Codex session on Windows. Its first question starts a setup that needs an administrator.
- Once an agent used a page, a guard listens with `onBeforeRequest` of that product's session, and Electron keeps only one such listener. A test that has to stop requests uses `onBeforeSendHeaders`.
- While anything listens to requests that a fake answers, Electron reports a redirected page with the status of the redirect. Real requests keep their own status.
- Read a terminal with `screen` in `tests/e2e/workbench.ts`. Find a point in it with `pointAt`, because a layer above the text takes the mouse.
- Chromium keeps its own files in the home folder on Linux. To prove that nothing was installed, use `installedByPublishers()` of `Computer`.
- A silent Windows uninstall returns code 0 before anything is removed, because the uninstaller continues as a copy of itself. Use `removeSilently` in `tests/native/windows.ts`, which waits for the result.
- Playwright keeps its pages focused, so `blur` never fires in a test. After Workbench refuses a navigation, Playwright waits for it forever. Press the control with `evaluate`.
- `lockSettings` of `Computer` makes every save fail until the test unlocks them.
- A download ends a navigation with `did-stop-loading` alone.
- Playwright empties `test-results/` on every run. Save screenshots in `artifacts/screens/`.
- Electron becomes ready only after its main module finished loading, so `main.ts` must not await the start.
