# Testing

## Test Framework

| Command | Runs |
| --- | --- |
| `pnpm type-check`, `pnpm lint` | Strict TypeScript, style and import boundaries |
| `pnpm test` | Vitest: unit tests and the shared agent adapter suite |
| `pnpm test:e2e` | Builds, then drives the app with Playwright |
| `pnpm package` then `pnpm test:native` | Installs, opens and removes the signed Windows test package |

The [Focus mock](../../../.impeccable/mocks/approved/workbench/source/README.md) has its own checks.

## Test File Organization

- `*.test.ts` beside the source covers one module.
- `tests/contracts/` runs the same suite against every adapter.
- `tests/e2e/` uses the built app. Test names start with the scenario number from [KWB-5](https://fuseki.dev/dashboard/items/KWB-5).
- `tests/native/` uses real packages. Files ending in `.linux.spec.ts` run only in the container.

## Test Structure

Real publisher downloads and installations run only in the container. It also runs the end-to-end tests on Linux and reads every supported shell:

```sh
docker build -t workbench-linux -f tests/native/linux/Dockerfile .
docker run --rm --security-opt seccomp=unconfined --shm-size=1g workbench-linux sh tests/native/linux/run.sh
```

The seccomp option lets Chromium build its own sandbox. Never start the app with `--no-sandbox`. `tests/native/linux/rpm.sh` checks the rpm on Fedora.

## Mocking

- Fakes live under `tests/`. The app has no test switch.
- `servePublishers` and `serveProduct` in `tests/e2e/workbench.ts` answer requests inside one Electron session. An address without an answer fails like a lost connection.
- `tests/fixtures/fake-agent.mjs` stands in for the agent commands and records every call. `FakeAgent` in `tests/fixtures/computer.ts` lists its faults: slow, silent or missing `app-server`, and a background program that holds the output.

## Fixtures and Factories

`Computer` in `tests/fixtures/computer.ts` is a throwaway member account with its own home, profiles, app data and PATH. Never run a test against the real `~/.claude` or `~/.codex`.

## Coverage

- A successful installation is proven only in the container. The Windows and macOS signature checks of a finished download have no end-to-end run.
- macOS is untested. Its removal code has unit tests with fakes.
- The mock's `check.mjs` verifies the two panes, product tabs, connection to the matching record, sample states, review decisions and offline launch.

## Test Types

Windows native tests read and press real windows through `tests/native/window.ps1`. They need a signed-in desktop.

## Common Patterns

- Chromium keeps its own files in the home folder on Linux. To prove that nothing was installed, use `installedByPublishers()` of `Computer`.
- A silent Windows uninstall returns code 0 before anything is removed, because the uninstaller continues as a copy of itself. Use `removeSilently` in `tests/native/windows.ts`, which waits for the result.
- Playwright empties `test-results/` on every run. Save screenshots in `artifacts/screens/`.
- Electron becomes ready only after its main module finished loading, so `main.ts` must not await the start.
