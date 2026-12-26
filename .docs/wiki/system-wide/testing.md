# Testing

## Test Framework

| Command | Runs |
| --- | --- |
| `pnpm test:affected [base] [--list] [--workers n]` | The fix loop: only what the change since `base` can affect, see [Selection by change](#selection-by-change). `--list` only prints, `--workers n` sets the e2e workers. `--no-native`, `--native-shard k/n` and `--linux` split the run for [the release workflow](#the-release-workflow) |
| `pnpm type-check`, `pnpm lint` | Strict TypeScript, style and import boundaries |
| `pnpm dev`, `pnpm dev --fake` | The app with hot reload, see [The Development Loop](#the-development-loop) |
| `pnpm test` | Vitest: unit tests and the shared agent adapter suite |
| `pnpm test:watch` | Vitest in watch mode: runs the tests of what changed on every save |
| `pnpm test:e2e` | Builds, then drives the whole `e2e` and `e2e-alone` set. Not a routine step: use `pnpm test:affected`, which runs it only when the selection says so |
| `pnpm test:e2e:dev <spec>` | Runs e2e specs against the program that a running `pnpm dev` keeps built, without a build |
| `pnpm test:native agents`, `pnpm test:native native.tabs` | Runs copies of the real agents against the fake products, see [Test Structure](#test-structure) |
| `pnpm video-tools` | Not a test: puts together the video tools of this computer in `artifacts/video-tools`, from pinned files, and has them write down the sample. `pnpm video-tools source-code` collects the source code that is published beside them: ffmpeg, its build scripts, and every library inside, fetched by those scripts' own steps. It runs on Linux only, with git, Subversion, Meson, Cargo and Python. The tools need Visual Studio's C++ files on Windows |
| `pnpm test:video [spec]` | Runs the video engine with those tools on made recordings, without a Workbench, see [Test Structure](#test-structure) |
| `pnpm measure:edges <folder> [name ...]` | Not a test: cuts every word, sentence and "um" by itself and says how much of the neighbours is lost, how much of the cut words stays and how loud the join is, see [Coverage](#coverage) |
| `pnpm measure:exports [--cuts 120] [--whole-picture-every 60] [--keep]` | Not a test: has the real page make three projects of 20 minutes, exports them and says how long each finished file takes, see [How Long a Finished Video Takes](#how-long-a-finished-video-takes) |
| `pnpm measure:words [settings.json] [name ...]` | Not a test: compares the words, pauses and "um"s that the engine hears with a larger model, with ffmpeg and with marks of a person, and says how long an hour takes, see [Coverage](#coverage) |
| Playwright project `live` | Drives the app on the live product sites with their test logins, see [Test Structure](#test-structure) |
| `pnpm package`, `pnpm package:updates`, then `pnpm test:native` | Installs, updates and removes the signed Windows test package, runs its helper, and runs routines while the window is closed |

The [Focus mock](../../../.impeccable/mocks/approved/workbench/source/README.md) has its own checks.

## The Development Loop

Change a file, see it in the dev window at once, check it with Playwright attached to that window, then run the tests of what changed. No build, package or container is needed for that.

1. `pnpm dev --fake` starts Workbench with the fakes of the e2e tests (`tests/fixtures/dev-world.ts`): Claude Code and Codex installed and signed in, Mentat, Fuseki and Benevox signed in with projects, records and routines, the publishers' recorded answers, and a proxy that lets no request reach the network. The member's home, profiles and app data are a throwaway `Computer` under `.dev/`. `pnpm dev` alone uses the real computer, agents and sites, with a profile of its own in `.dev/profile`, apart from an installed Workbench. Both folders are ignored by git. An agent working on this repository uses `--fake` only: plain `pnpm dev` runs the installed agents for their checks.
   - Without `--fake`, the runner asks `http://localhost:3302/api/health` once at its start. When a Benevox answers there, the Benevox tab opens that one with its local gateway and tool server (`packages/products/src/benevox/local.ts`), and the sign-in stays the live one.
   - Both offer the video tools that `pnpm video-tools` made here, downloaded from the runner itself. Without them the runner says so, and Workbench offers none.
2. A change in `apps/desktop/src/renderer/` appears in the open window at once through Vite's hot module replacement. React Fast Refresh keeps the state of a component whose module exports only components. Other modules load the page again.
3. A change of the main process or of anything it imports is built again in watch mode. The old copy starts to leave as soon as the change is seen: Workbench ends its agents, shells and checks as on a member's close, the sites' storage is written, and the runner ends the rest of Chromium. The new copy starts as soon as the build is done. A change of the preload loads the window again, and one of the editor's preload the sites. The video engine is built like the main process, and its change restarts Workbench too.
4. The dev window keeps a debugging port open, 9333 or `WORKBENCH_DEBUG_PORT`. Attach with `pnpm exec playwright-cli attach --cdp=http://127.0.0.1:9333`, or with `chromium.connectOverCDP` in a script. The window's page is the one at `app://workbench/`. Each site is a page of its own.
5. `pnpm test:watch` runs the affected unit tests on every save. `pnpm test:e2e:dev tests/e2e/<name>.spec.ts` runs e2e specs against the program `pnpm dev` built and the page its server serves. Each test still starts its own copy, with its own fakes and data. Before a commit, `pnpm test:affected` runs what the change can affect, see [Selection by change](#selection-by-change).

The runner is `packaging/dev.ts`. It writes the server's address to `.dev/dev.json`, and loads `packaging/dev-hook.mjs` into Electron, which takes the runner's orders over a local connection, `tests/fixtures/video-tools.mjs` when there are video tools, and `tests/fixtures/dev-world.mjs` under `--fake`. `WORKBENCH_DEV_WORLD_HOOK` names another module in that one's place, such as `file-window.mjs`, which answers for the computer's own window for choosing a file. Closing the window ends the loop.

Only a program built by `pnpm dev` reads `WORKBENCH_DEV_SERVER`, and only then serves its page from the server, under the same `app://workbench` origin and with a policy that allows the server's inline start and its change notices. `packaging/build.ts` replaces that variable, and `WORKBENCH_DEV_BENEVOX` for the local Benevox, with nothing, so both branches, `infrastructure/dev-page.ts` and the local addresses drop out of the program. `packaging/dev-mode.test.ts` builds both and proves that the released program and page hold none of the dev mode. The debugging port works because a test channel build accepts it. A released Workbench still refuses every remote debugging switch (`domain/remote-control.test.ts`). Don't run `pnpm build` while `pnpm dev` runs: it replaces the dev program in `dist/` until the next change.

## Selection by change

A change runs only the tests it can affect, and everything runs only when the selection says so.

- **The fix loop** is `pnpm test:affected`. It compares with the merge base with `main`, or with the commit it is given, and takes uncommitted and new files too. It prints each changed file, each selected test with the reason, and the specs for the Linux container. Then it runs the type check and ESLint on the changed files side by side, `vitest related` for the changed source and test files, the build, and the selected specs of `e2e`, `e2e-alone`, `video`, `native` and `live`, in that order. It stops at the first step that fails. `--list` only prints. `--workers <n>` sets the end-to-end workers. The native specs first make the packages and the signed releases, the video specs need the tools of `pnpm video-tools`, and the live specs read the test logins from `.fuseki/.env` or the file `WORKBENCH_LIVE_ENV` names.
- **A release** runs `pnpm test:affected <last production tag>`, on Windows and with the container's list in the container, not every suite, see [The Release Workflow](#the-release-workflow).
- **The lanes of a release** — `--no-native` runs everything but the native specs, and `--no-live` everything but the live specs. `--live-only` runs only the live specs, with the build they need. `--native-shard <k>/<n>` runs only the k-th of n equal parts of the native specs, through Playwright's `--shard`, with the build and packages they need, and leaves the type check, lint, list of specs and unit tests to the `--no-native` lane. `--native-shard`, `--live-only` and the two `--no-` flags exclude each other. Any of them leaves out the video specs, because no lane has the video tools. `--linux` only prints the container's part of the selection that Windows would make, on one line: `everything`, `nothing` or the spec files for `run.sh`. `node tests/affected/cli.ts <base> --linux` needs no installed packages.
- Run it on Windows under the hidden desktop like any test that opens a window.
- `tests/affected/map.ts` maps source globs to the specs that exercise them. End-to-end, native and live specs start the whole app and import none of its source, so no import graph finds them. Each entry was checked against what its specs do: the screens they open, the tools they call and the helpers they import. Vitest finds its own tests through imports, so an entry names unit tests only for a file they read without importing it, such as `link.cs`.
- The rules: a changed spec or unit test selects itself. A changed helper or fixture selects every test that imports it or names its file, also through other helpers. Of the live specs it selects only `sites.spec.ts`, unless the helper is the live specs' own. A change in `packages/contracts` or other shared code selects the entries of that file, and `vitest related` the unit tests that import it. A path the map doesn't know, the lockfile, `tsconfig.json` and the files that bundle the program select everything, and so does a manifest when anything but its `scripts`, `exports` or `description` changed. How the tests run selects only what it can change: ESLint's config the lint of every file, Vitest's config every unit test, and `playwright.config.ts` or `tests/electron-ready.ts` a list of every spec of every project and `start.spec.ts`. The container's image and runner select one stage in the container, `released.linux`, and its helper scripts the stages that use them. The C# compiler selects what the launcher and the link serve. So a release whose test tools changed doesn't run every suite for that. Native specs that never start Workbench, such as `window` and `login-task`, are left out when the program's core changes. A change of the video engine or its tools selects `tests/video` and `editor.spec.ts`, and what the engine writes also `full-disk.linux.spec.ts`. The page's styles select no installed program and no live site, and a screen selects the native specs in `SCREENS` of the map instead of every update. Documents, `LICENSE`, `.gitleaks.toml` and `.github/workflows/release.yml` select nothing: the workflow is proven by its runs on GitHub.
- Files ending in `.linux.spec.ts` are selected on Linux only, and those in `WINDOWS_ONLY` of the map on Windows only. On Windows the command prints the container's specs, the end-to-end ones included, as arguments for `run.sh`.
- `tests/affected/affected.test.ts` fails when a source file, a helper or a spec belongs to no entry, or when the map names a file that doesn't exist. A new file gets its entry in the same change.

## The Release Workflow

`.github/workflows/release.yml` publishes Workbench on every push to `main` and a Workbench Dev pre-release on every push to `dev`. It runs only for a push to `razvanpiticas/kyiaku-workbench`, so a pull request, also from a fork, starts nothing and reaches no secret. Pushes of one branch queue and never cancel each other. What a release holds and how members update from it is in [Channels and releases](architecture.md#channels-and-releases).

| Job | Runs on | Does |
| --- | --- | --- |
| `plan` | ubuntu-24.04 | `node packaging/release-plan.ts`: version, tag, title, pre-release or not, and `base`, the last production tag `vM.m.p`. It also looks whether the release `video-tools-<version>` of `packaging/video-tools/version.json` is there, and fails when its contents changed since then under the same number. Before the first production release `base` is the tag `release-baseline`, which marks `main` as it was before releases existed. With neither tag the plan fails. Writes the release notes, one line per commit subject since `base`. On `main` it also asks GitHub for a passed run of this workflow on `dev` for the same commit |
| `test-windows` | windows-latest, 9 lanes at once | Lane `rest` runs `pnpm test:affected <base> --no-native --no-live`. Lanes `1/8` to `8/8` each run `pnpm test:affected <base> --native-shard k/8`. Every lane runs to its end (`fail-fast: false`), so one run names every failure |
| `test-live` | windows-latest | `pnpm test:affected <base> --live-only` with the live test logins. It runs on every release and shows its result, but `continue-on-error` keeps it from stopping one: the live specs read what the real sites show today, which changes with their own deployments |
| `test-linux` | ubuntu-24.04 | `node tests/affected/cli.ts <base> --linux` picks the container's specs. On `nothing` it stops. Otherwise it builds `tests/native/linux/Dockerfile` and runs `run.sh` with those specs, or all of them on `everything` |
| `build-video-tools` | the four computers of `package` | Only when that release of the video tools isn't there. `pnpm video-tools`, which fails unless the finished tools hear the sample right, and on Linux x64 the source code of ffmpeg and of every library inside. It keeps them in the run and publishes nothing |
| `package` | windows-latest (x64), windows-11-arm (arm64), ubuntu-24.04 (x64), ubuntu-24.04-arm (arm64) | `pnpm package <version>` with the channel's release key, and on Linux the GPG key. It first takes the list of the video tools, from their release or from this run, signs it and puts it into the program. A released package without one fails. The Linux x64 runner also exports the public GPG key as `workbench-release-key.asc` |
| `publish` | ubuntu-24.04 | `node packaging/release-files.ts release` checks that exactly the channel's files arrived, and every `.asc` is verified against the exported key and its fingerprint in the workflow. The release is created as a draft, its uploaded files are checked again, and only then is it made public: Latest on `main`, a pre-release that is never Latest on `dev`. Right before that, video tools that this run built get their own release, after a check of all 11 files and digests. It stops when the other branch published the same version with other files meanwhile. One branch publishes at a time. A failure or a cancellation deletes the drafts |

- **Retries** — On GitHub and in the container (`CI` set) Playwright runs a failed test once more (`retries` in `playwright.config.ts`). The gate fails only when a test fails twice; one that passed the second time is listed as flaky in the log.
- **Gate** — `package` runs only when `test-windows`, `test-linux` and `build-video-tools` passed or were skipped, and `publish` only when every package passed. Any failure or cancellation publishes nothing.
- **main after dev** — `main` reaches a commit only by a fast-forward to `dev`. When this workflow already passed on `dev` for the same commit, it compared with the same production tag, so `main` skips both test jobs and only packages and publishes.
- **Secrets** — `WORKBENCH_PRODUCTION_RELEASE_KEY` on `main` or `WORKBENCH_DEV_RELEASE_KEY` on `dev` signs the manifests. `WORKBENCH_GPG_PRIVATE_KEY` and `WORKBENCH_GPG_PASSPHRASE` sign each rpm and every Linux file's `.asc`. `MENTAT_UI_USERNAME`, `MENTAT_UI_PASSWORD` and the same pairs for `FUSEKI`, `BENEVOX` and `KYIAKU` are the live test logins, written only in `test-live`; that job fails when one is missing. Each goes to a file in the runner's temporary folder, never to a command line, and is deleted at the end of its job. The GPG key's fingerprint is public and stands in the workflow as `WORKBENCH_GPG_KEY`.
- **The Windows runner** — Its screen starts at 1024 by 768, smaller than the app's window of 1440 by 900, so the first step sets 1920 by 1080, the most its display takes, and fails when the screen stays smaller. `TEMP` and `TMP` point at the runner's temporary folder, because the runner's own is a short name, `C:\Users\RUNNER~1`, that the app writes out in full. The end-to-end workers are a quarter of the processors as everywhere, one on this runner. The runner has PowerShell 7 and runs as an elevated administrator, see [Common Patterns](#common-patterns).
- **Not run there** — The video specs, and in `editor.spec.ts` the two tests with files of a member, which are skipped where `pnpm video-tools` never ran. Run both here before a push that changes the engine or its tools.
- **What a failure leaves** — The `test-results` of the `e2e`, `e2e-alone` and `native` projects and `artifacts/screens/*.png`, as an artifact of the run for seven days. The live specs' results stay out, because they show the real sites' test accounts. The container mounts `test-results/` to keep its own.
- **CI is never the debug loop** (`CLAUDE.md`) — Read a failed run's log once with `gh run view <id> --log-failed` and list every failing spec. Reproduce each one locally on its own: `pnpm test:e2e:dev <spec>` or `pnpm test:e2e <spec>` on Windows, `pnpm test:native <spec>`, or `tests/native/linux/run.sh <spec>` in the container. Push once, with every known failure fixed. A spec that fails only on the runner gets its own small job or `workflow_dispatch` input that runs just that spec. Never push a guess, and never fix one failure per run.

## Measured Times

Of 22 to 25 December 2026. A change that makes one of these clearly slower is fixed before it is committed.

| Suite | Tests | A release on GitHub that runs everything | This computer, beside other sessions |
| --- | --- | --- | --- |
| Type check and lint | | in the `rest` lane | 29 s |
| Unit and contract | 1196 | 41 s, for 903 tests | 1 min 20 s |
| `e2e` | 175 | 12 min with one worker | 10.9 min with four workers |
| `e2e-alone` | 28 | 2.3 min | 4.5 min |
| `video` | 16 | not run there | 1.2 min for 15 of them, with their files there already |
| `native`, Windows | 50 | 4 to 8 min for each of the eight lanes | 31.7 min with both real agents, after 15 min for the packages |
| Linux container | | 33 min, 6 of them for the image | 18 min native and 20 min end-to-end |
| `live` | | 28 min | not measured whole; `routines.spec.ts` 28 s for two products |

### How Long a Finished Video Takes

From the press on **Export the video** to the file in its folder, by `pnpm measure:exports`. Each film is 20 minutes long, in 1080p at 30 pictures a second, with 120 cuts, one every 10 seconds. Its recording is made: 21 minutes at 8 Mbit/s, with a whole picture every 2 seconds and the voice of the recorded sample.

| Film | Before BEN-22, 25 December 2026 | After it, 26 December 2026 | After it, on six cores and the built-in chip | On the reference computer |
| --- | --- | --- | --- | --- |
| Cuts only | 5 min 56 s | 42 s | 39 s | to be measured again |
| The same with 30 titles of 4 s and 30 zooms of 5 s | 6 min 15 s | 1 min 45 s | 2 min | to be measured again |
| That one again, after one word of a title was changed | 6 min 27 s | 8 s | 8 s | to be measured again |
| That one again, after one spoken word was cut in its first minute | 5 min 53 s | 15 s | 14 s | to be measured again |

The same films made otherwise, after BEN-22, on the same computer with all its cores. No time from before exists for them:

| Film | Whole picture every 250 | 163 cuts | No video chip for encoding |
| --- | --- | --- | --- |
| Cuts only | 2 min 20 s | 57 s | 1 min 4 s |
| Titles and zooms | 2 min 39 s | 1 min 45 s | 3 min 12 s |
| One word of a title | 9 s | 7 s | 8 s |
| One spoken word | 19 s | 14 s | 13 s |

- **Computer** — Processor Core i9-11900H with 16 threads, video chip NVIDIA GeForce RTX 3080 Laptop, Windows 11. The reference computer is a laptop from 2021 or later with a 6-core processor and its built-in Intel or AMD video chip.
- **Other programs** — Before BEN-22 they kept a third of the processor busy, afterwards 5 to 10 of 100. So the two columns differ a little more than BEN-22 alone explains. While another program made a video beside it, on the processor and on the NVIDIA chip, the film with cuts only took about a minute in place of 42 s.
- **Six cores and the built-in chip** — The same computer again, held to six of its eight cores (12 threads) and to its Intel UHD Graphics. It comes nearest to the reference computer here, but isn't it: such a laptop's cores may be slower. The two runs before, with nearly the same code, took 45, 121 and 147, 8 and 10, and 14 and 17 s. With cuts only the NVIDIA chip is no quicker, because its encoder takes most of the time.
- **Made again** — Of the picture, in the order of the first table: 132, 492, 4 and 1.6 seconds of 1,200. With a whole picture every 250: 509, 790, 4 and 6.8. With 163 cuts: 174, 517, 4 and 0.7. The sound is made anew in the first two and in the last one.
- **Times vary** — Four runs on all cores that day, with nearly the same code, gave 42 to 46, 93 to 105, 7 to 8 and 14 to 15 s.
- **Before BEN-22** every export drew all pictures and made all of the sound anew. The time left that Workbench said after the first 10 seconds was wrong by 33 to 83 seconds at most. Now it was within a fifth or 5 seconds nearly always: 100 of 100 times for the first table and without a video chip, 95 for the film with titles and a whole picture every 250, and 93 for that with 163 cuts. It is least sure until the sound is made, in the first 15 to 25 seconds, and when the export before was another kind of film.
- **Without a video chip for encoding** — Workbench was started with `--disable-accelerated-video-encode`. The graphics chip still drew.
- **To run it** — `pnpm dev` shows a local Benevox that is served as it is published (`next build`, `next start`), signed in, with the video tools installed. The window is in front, no other program works, and no other debugger is attached: one that listens to the page's requests copies every encoded piece, and an export took 9 min 40 s beside one. The first run takes about ten minutes longer: it makes the recording and has its words written down.
- The command has what lies on the films, and the steps in the editor come from a checkout of Benevox beside this one, or where `MEASURE_BENEVOX` says. It also says how much of the picture was made again, once Workbench tells that. Each project is deleted before the next one is made. `--keep` leaves the finished files in their folder.

## Test File Organization

- `*.test.ts` beside the source covers one module. Many start real programs.
- `tests/contracts/` runs the same suite against every adapter.
- `tests/e2e/` uses the built app. Test names start with the scenario number from [KWB-5](https://fuseki.dev/dashboard/items/KWB-5), or with the name of the scenario, as those of the routines do. `editor.spec.ts` proves the link to Benevox's page, full screen, the row in Settings, and one recording from adding it to the finished file with nothing sent out.
- `tests/video/` starts the video engine in the test's own process, with the real tools.
- `tests/live/` signs in to the real sites and agent servers. `sites.spec.ts` only reads. `console.spec.ts` reads in all three products, changes and deletes records of its own in Mentat and Fuseki, and goes on after a token ended and after a sign-out. `focus.spec.ts` outlines records that it creates and deletes in both. `deletes.spec.ts` deletes Fuseki items with the tool and with the site's button. `agents.spec.ts` uses the pages and only reads. `routines.spec.ts` runs every routine that each product ships with Run now, with a small client in place of the agent, which ends the run at once: each leaves one run and one report in the test account. `speed.spec.ts` measures what an agent does on the pages, ten times each or `WORKBENCH_ROUNDS`, from the agent's call to the result on screen, and splits the time into Workbench, the site and the network. It writes every sample to `WORKBENCH_SAMPLES` or its output folder, and makes and deletes test items of its own in Fuseki and Mentat. Everything they make is titled "KWB-5 test …" and named in their annotations. Mentat deletes no project, so `mentatProject` in `steps.ts` uses the same two again.
- `tests/native/` uses real packages. Files ending in `.linux.spec.ts` run only in the container.

## Test Structure

Real publisher downloads and installations run only in the container. It also runs the end-to-end tests on Linux, reads every supported shell, uses the window with a real mouse and keyboard, opens sessions with the real agents and sets up last30days and Treg in them:

```sh
docker build -t workbench-linux -f tests/native/linux/Dockerfile .
docker run --rm --security-opt seccomp=unconfined --shm-size=1g --tmpfs /small:size=900m,mode=1777,exec workbench-linux sh tests/native/linux/run.sh [spec ...]
```

`full-disk.linux` installs the system's ffmpeg and lets the video engine write until the small disk is full. The container never downloads the video tools: its released package has a list that only has the right form.

With spec files as arguments, as `pnpm test:affected` prints them, `run.sh` runs only their stages and the stages they need first: the real agents from their publishers before `tools.linux`, and `presence.linux` and `update.linux` before `remove.linux`. Without any it runs everything. A failed end-to-end test doesn't stop the later stages.

Codex's checksums come from GitHub's API, which allows an address 60 questions an hour, and GitHub's runners share theirs. So the installation asks the API first how much is left, which costs nothing. With too little it skips Codex, after Claude Code is proven, and the stages after it test Claude Code alone. Each such test prints a line "Not proven in this run" with the reason, which GitHub shows on the page of the run (`tests/native/publishers.linux.ts`). A Codex that is missing for another reason still fails. No other test asks that API. The second try of a test with the real agents starts from the member's home as the first one found it.

The Dockerfile installs the packages from the manifests and the lockfile alone, and copies the source after that, so a change of the source reuses the installation and only builds and packages again. The image takes the installed packages in a layer of its own too. Only a change of a manifest or the lockfile installs again.

The image also holds a package of the released channel, signed with a throwaway release key and a throwaway GPG key. The image's build fails unless all four `.asc` files verify and `rpmkeys --checksig` accepts the rpm's own signature. `released.linux.spec.ts` installs it last and proves that it can't be started with remote debugging.

The workflow runs the container on GitHub too, see [The Release Workflow](#the-release-workflow).

`pointer.linux.spec.ts` needs a window manager, which `tests/native/linux/desktop.sh` starts.

The seccomp option lets Chromium build its own sandbox. Never start the app with `--no-sandbox`. `/small` is the disk that `full-disk.linux.spec.ts` fills to its last byte. `tests/native/linux/rpm.sh` checks the rpm on Fedora.

The video specs need `pnpm video-tools` once. `tests/video/make-recordings.ts` makes their files in `artifacts/video-recordings` when a spec first asks for them, and later runs use them. `node tests/video/make-recordings.ts <ffmpeg>` makes all of them.

| Function | Makes | Size |
| --- | --- | --- |
| `makeRecordings` | Thirteen recordings: one for each kind of file that a founder may add, and those that must be refused | 260 MB, a minute |
| `makeFilmFiles` | What a video gets beside its recordings: a voice with the noise of a fan, a song in six kinds, a short sound, a see-through, a turned and a large picture, a WebP, and three pictures that stop in the middle and must be refused | 40 MB |
| `makeCameraPair` | A recording of 31 minutes and its camera's file, which starts 1.84 s earlier, has a clock that runs 60 parts in a million faster and another microphone | 460 MB, four minutes |

The recordings and the pair have a clock and a number in the picture, and a corner that turns white while the sound beeps, so `flash-and-beep.ts` can tell whether sound and picture belong together. Nobody speaks in them. The one voice is that of the recorded sample, `packaging/video-tools/sample.mp4`, which `makeFilmFiles` mixes with the noise of a fan.

The live tests read `MENTAT_UI_USERNAME`, `MENTAT_UI_PASSWORD` and the same pair for `FUSEKI` and `BENEVOX`. Load them from a file, so no value reaches a command line:

```sh
pnpm build
node --env-file=.fuseki/.env node_modules/@playwright/test/cli.js test --project=live
```

Real agents run from copies that two variables name. Without them the native test is skipped and the live test uses a small client instead. Copy `codex-code-mode-host.exe` beside `codex.exe`: without it Codex calls no tool, and still ends without an error:

```sh
WORKBENCH_REAL_CODEX=<copy of codex.exe> WORKBENCH_REAL_CLAUDE=<copy of claude.exe> pnpm test:native agents
```

With the same two variables, `background.spec.ts` lets each real agent do one short routine for a fake Mentat while the window is closed, on Windows only. Nothing plays the model there: the agent works with the account that is signed in on the computer, and each run costs a little of its allowance. `background-world.mjs` in `tests/fixtures/` connects the Workbench that the helper starts to the test's fake products.

The live tests need Microsoft Edge, which plays the member's own browser with an empty profile. Every request of a site to its services that isn't a read is stopped, and the test fails if one was sent. The test report names each record that `deletes.spec.ts` created. Fill a login only with `signInWith`, because Playwright prints the values of a failed step. Hide the account with `hideAccount` before a picture. The landing pages count their visitors, so the tests stop those requests. Sign out only with the site's own `/api/auth/signout`, as `console.spec.ts` does. It ends the sign-in of this one browser. The page behind the site's button goes on to the identity provider.

`tests/native/tabs.spec.ts` opens four sessions of both real agents at once, on Windows only. `Model` in `tests/fixtures/model.ts` plays the model of both, so their own terminals run as a member sees them. The test prints the memory and processor use after each tab. `tests/native/usage.ts` counts as links only the processes whose `--session` stands alone, because Codex's own command line names it inside its settings.

## Mocking

- Fakes live under `tests/`. The app has no test switch.
- `servePublishers` in `tests/e2e/workbench.ts` answers requests inside one Electron session. An address without an answer fails like a lost connection. End-to-end tests start the app with a dead proxy, so none of them reaches a live site.
- `ReleaseHost` in `tests/fixtures/release-host.ts` is a local HTTPS server. Two Chromium switches send every address of the app to it and accept its one certificate, so nothing leaves the computer and no certificate store changes. It also answers as every product's site, session and membership. Give it a `ProductRealm` in `products`, and that product also has records and an agent server. `asked` lists every request with the version of Workbench that sent it. It can cut, slow down or change a download, sign it with another key, or offer a release that fits on no disk.
- `pnpm package` gives a test package the version 0.1.0, whichever `apps/desktop/package.json` declares, so the releases below are always newer. A program that runs from the source has the declared one, `DECLARED_VERSION` in `tests/e2e/workbench.ts`.
- `pnpm package:updates` makes signed releases. 0.2.0 works. The others fail once they really start, through `tests/fixtures/broken-main.js`: the app of 0.3.0 ends at once, the helper of 0.4.0 ends at once, the page of 0.5.0 shows nothing and the helper of 0.6.0 answers nobody. On Linux there is also a 0.7.0 package to install by hand.
- `ProductRealm` in `tests/fixtures/product-realm.ts` stands in for a product's site, sign-in realm and agent server. Its `records` have their own pages, which draw `data-entity` `drawDelay` milliseconds after they loaded. With `ownNavigation` its pages have a router like the real sites', which goes to the next page without loading a document. With `navigation` they publish the navigation contract of decision R in their own world, answering each event as told (`answers`, `refuses` or `silent`); `window.heard` keeps every event with the type of its detail, `window.routed` counts the router's pages, a test may change `window.replies` on an open page, and `redirects` sends the contract's navigation on to another path without an answer. A record with a `project` is missing in every other one, and a delete removes it. Its `member`, `account`, `agent`, `broken`, `routines`, `adminRoutines` and `brokenTool` fields choose what the product answers, and `calls` names the account behind each tool. `lost` drops the answer of a tool that ran. Its pages leave a cookie in the browser as the real sites do, so set `member` or `account` before the page that changes them. `accounts.spec.ts` uses `ReleaseHost` instead, where Chromium keeps the cookies itself. Its landing page is `/`, and `signInFromLanding` in `tests/e2e/agent-session.ts` goes the whole way from there. `slow` of `RealmServer` delays an answer whose request already took effect. The `products` fixture connects it to the app and can cut the connection.
- `ProductRunner` in `tests/fixtures/product-runner.ts` is the `runner` of a `ProductRealm` and keeps the products' own rules for routines: which computer runs one, what is due, missed or waits, one catch-up for all missed times, and a computer that went silent. Its clock is the test's (`now`), an answer can get lost (`losesAnswer`), and without a `contract` the server is an older one. `tests/contracts/routine-runner.test.ts` checks Workbench's schemas against the contract file that the products share. `tests/e2e/routines.ts` holds the steps of the routine specs, and `PluginEntry` there plants a plugin's entry.
- `Collector` in `tests/fixtures/collector.ts` takes usage events on this computer and refuses any with an unknown field. `tests/fixtures/cohort.ts` is a week of events with known results. Never name a live address in `WORKBENCH_TRACKING_URL`.
- `tests/fixtures/publishers/` holds what the publishers really served, OpenAI's installer for macOS and Linux included. A contract test runs that script with a small package. The Windows script changes the registry, so on Windows only `runPublisherScript` is tested, with scripts that ask for files the same way.
- The `scale` option of `tests/e2e/workbench.ts` starts the app at another display scale. Use it for a layout with little room, because letters and lines fall on whole pixels and a screen at 100% needs other room than one at 150%. `acrossLine` in `tests/e2e/line.ts` reads the screen's pixels across the line.
- `WindowsPointer` in `tests/e2e/pointer.ts` clicks like Windows does: it asks the window who gets the click at that point, and posts the messages that fit the answer. It moves no real mouse.
- `TestSite` in `tests/fixtures/site.ts` is the line to one fake product with its sign-in behind it, for tests without Electron. `signIn` switches the account.
- `tests/fixtures/deaf-page.mjs` keeps input from the first pages of a window, as many as `DEAF_PAGES` says. The `before` option of `tests/e2e/workbench.ts` names a module that runs ahead of Workbench's own code.
- `tests/fixtures/spell-check.mjs` gives the member a language that Windows has no spell checker for, so Chromium needs a dictionary on every system. It sends all requests to the test's own proxy, which answers nothing.
- `VideoToolsHost` in `tests/fixtures/video-tools-host.ts` offers video tools to a program from the source, with a list signed by a key of its own: `small()` with tools that do nothing, for everything around the download, which `hold` stops in the middle, and `installed()` with the real ones of this computer. The `before` option takes its hook.
- `file-window.mjs` in `tests/fixtures/` answers for the computer's own window for choosing a file, with the path that stands in the file `WORKBENCH_FILE_WINDOW` names. No test opens the real one.
- `Startup` in `tests/fixtures/startup.ts` reads the real startup entries and helper processes of one test. It finds them by the test's own data folder and removes them afterwards.
- `tests/fixtures/fake-agent.mjs` stands in for the agent commands, their sign-in and their interactive session, and records every call. It starts the session's tool server with the settings it was given, like the real agent. `restart` in its terminal makes it start itself again with the same arguments, `crash` ends it at once, and `work`, `ask` and `rest` tell the terminal what it does. `ask` of `Computer` uses a tool through it. A product's own tool has the product in front there, such as `mentat_add_entry`, and the fixture finds the server that it stands in. With several sessions of one agent, name the folder of the one you mean. `sessions` lists all of them.
- `tests/fixtures/real-agent.mjs` runs a real agent without an account. With `interactive` in `FakeAgent` the real Claude Code runs in the terminal itself, and a test types into it and answers its permission questions. Codex calls tools without its model. A local server plays the model of Claude Code and asks for the tool that the test names. The lists of tool servers and plugins come from the real program too.
- `FakeAgent` in `tests/fixtures/computer.ts` lists its faults: silent or missing `app-server`, and a background program that holds the output. With `updates` its command is gone for three seconds while it replaces itself, like the real Claude Code. With `holds`, or `updates` set to `held`, the agent waits until the test calls `release` of `Computer`.
- `tests/fixtures/fake-tools.mjs` keeps the fake agents' plugins and tool servers, Treg included, and `tests/fixtures/fake-runtime.mjs` stands in for Python and Git.
- `tests/native/linux/treg.mjs` stands in for treg.to in the container, where the real agents reach it at its real address. Never finish an authorization on the real Treg.

## Fixtures and Factories

`Computer` in `tests/fixtures/computer.ts` is a throwaway member account with its own home, profiles, app data and PATH. The member's name is part of every path. On Linux and macOS its PATH holds links to the system's programs without Python and Git, which only `provide` adds. The update tests use Ștefan and the Windows removal tests O'Brien, because such names broke system commands. Never run a test against the real `~/.claude` or `~/.codex`.

## Coverage

- A successful installation is proven only in the container. The Windows and macOS signature checks of a finished download have no end-to-end run.
- `release.yml` is proven only by its runs on GitHub. `packaging/release-plan.test.ts`, `release-files.test.ts`, `channel.test.ts` and `linux/sign.test.ts` cover the plan, the file names, the channels and the GPG signatures; the rpm signature only where `rpmsign` exists. The update redirects of kyiaku.com live in that site's repository.
- A revoked membership and a refused agent are proven only with `ProductRealm`. The test logins can't lose their access. The live test replaces Mentat's membership answer to prove that the real site then asks for a new sign-in.
- Error pages are proven only with `ProductRealm`.
- Each product has one test login, so a switch of the account is proven only with the fakes: in both real agents, and with Chromium's own cookies in `accounts.spec.ts`.
- The live test proves that a real sign-in of each product gives an `active` event under the account of its own token.
- Console messages are proven with the fake agents in `messages.spec.ts`: lists, changes and questions of both agents, folded older messages that open and fold with a press and with Enter, F6, plain text, the limits, 390 px and the largest text. `layout.spec.ts` picks each of the five text sizes by mouse and keyboard and checks the terminal's font size, and `settings-store.test.ts` reads settings files from before the sizes (`large` true as Larger, false as Standard). `pointer.spec.ts` presses a folded message and an answer through Windows, and `pointer.linux.spec.ts` with the real mouse and keyboard, F6 and Enter included. Where they can stand in the terminal was tried by hand with the real Claude Code and Codex in xterm's own buffer, see [Console messages](architecture.md#console-messages). The native `agents.spec.ts` proves that the real Claude Code and Codex list records and wait 75 seconds for an answer, longer than Codex's own limit. How a real model chooses to use `show_list` and `ask` is unproven, because no test runs one.
- The Windows link `session-link.exe` is proven in `apps/desktop/src/infrastructure/session/windows-link.test.ts`, which compiles it as the build does and runs it against the window's real gate: bytes both ways with either slash in the address, a wrong, empty or missing secret, a window that doesn't know the secret or never answers, the secret file away while it is connected and back for an agent that starts itself again, and an ended session. The native `agents.spec.ts` and `tabs.spec.ts` prove it with the real Claude Code and Codex, the restart for another renderer included. Linux and macOS keep the packaged program as the link.
- Saved and shown events are proven with `ProductRealm`. No live test names a collector while it changes a record.
- Playwright sends its clicks into the page, so they arrive even where the title bar, a site or the system would take them. Two tests cover that. `pointer.spec.ts` asks Windows about every control of every screen and menu, in a normal and a maximised window, with and without a site, at two scales, and clicks each one that nothing of the page, such as an open list or a question, lies over. `pointer.linux.spec.ts` walks through the app with `xdotool` alone.
- Windows follows a press on its own window buttons and a move of the window with the real mouse, which no test may take. There the test checks whose click it is, and sends the command of the button. The container presses and drags for real.
- Copy and paste in the terminal run only in the container. Anywhere else the clipboard belongs to whoever runs the tests.
- Closing Workbench during an update of Claude Code is proven end to end with the fake agent. The native test proves that a real copy reads its updates as off with a session's settings. The real update was watched once by hand in a container, with the npm installation.
- A completed provider sign-in and a conversation with a real model have never run, because no test account exists. The container opens real sessions with a token and a key that were never tried.
- No test connects to the real Treg account. The app reads its real public metadata only when someone runs it by hand.
- macOS is untested. Its removal code has unit tests with fakes, and only the text of its LaunchAgent and its update paths are checked.
- A restart for an update is proven with the packaged app when it meets a session, an agent that still starts, saved changes or an agent's own update. `restart.spec.ts` has the session, its changes and the start, and also proves that a version on trial reaches no product.
- The macOS menu and a system that shuts down aren't tested.
- Updates are proven with the test key on Windows 11 and in the container. The end-to-end test shows their states from messages the test sends, because a copy run from source can't update itself.
- No test covers Ubuntu's user namespace restriction or a trial that hangs until its time is up. The power cut during a trial is the record and settings it leaves, written by the test.
- A WSL tab is never opened by a test, because the systems there belong to whoever runs it. Only their names are read.
- No test signs out or restarts the computer. Windows runs the registered logon task with `schtasks /Run`. The container runs the autostart entry with `dex`.
- A delete by an agent is proven live in Fuseki and Mentat. That the agent asks the member first is proven with the real Claude Code in its manual mode. The real Codex was watched by hand through its `app-server`: it asked before a tool that changes and one that deletes, and not before a reading one.
- Routines are proven in parts:
  - The page, choosing, moving, missed times, **Run now** and **Stop** with the fake products (`routine-choice`, `routine-rows`, `routine-runs`, `routine-missed`).
  - A run with the window closed in `background.spec.ts`, once with the fake agent and once with each real one, on Windows. In the container `background.linux.spec.ts` proves the start and the end without a window, not a run.
  - A plugin's entry on the real Task Scheduler and crontab in `plugin-entry.spec.ts` and `plugin-entry.linux.spec.ts`.
  - The live products in `tests/live/routines.spec.ts`, with **Run now** and a small client as the agent.
  - No test lets a real agent work for a live product, waits for a scheduled time there, uses two computers or cuts the power.
- Video editing is proven in parts:
  - The contract, who may ask, the download, the files, the words, the exports and an agent's tools in unit tests beside their source.
  - The engine with the real tools in `tests/video/recordings.spec.ts`: every kind of recording read and left as it was, copies, silence, a joined film whose sound stays with its picture, x264, and subtitles.
  - Everything beside the recordings in `tests/video/sounds.spec.ts`: songs and pictures read or refused, the camera of the made pair within one picture at three places, loudness as ffmpeg measures it, a voice cleaned in `Medium` beside a fan that swells and goes on alone, a song made readable, and a finished film as loud as it should be. `Light`, `Strong`, words that stay understandable and a real fan were measured by hand, see [ADR-003](decisions/ADR-003-the-page-draws-a-film-and-an-engine-beside-workbench-makes-the-file.md).
  - The mixer in `sound-mix.test.ts`, by the cases of `tests/fixtures/sound-mix-v1.json`. Benevox runs the same cases on the same file, and the test on each side fails when the SHA-256 of either changes. `line-up.test.ts` finds made sounds, also a camera's beside a short recording, and refuses files without a common sound.
  - The whole way through the window in `editor.spec.ts`: with a small recording, and with a camera, a picture, a clip, music and a cleaned voice. Both prove that no picture and no sound leaves the computer. The test's page plays Benevox's and hands over whole pictures. Drawing, the video chip and playing are proven in Benevox's own repository.
  - `whisper-listener.test.ts` reads made-up output of the speech program. That it hears a voice right is proven only when `pnpm video-tools` hears the sample.
  - No test uses a computer with arm64, another graphics card, the real download from GitHub, or a link that a browser opens.
- `pnpm measure:words` needs recordings of your own and a yardstick, named in `artifacts/measure-words/settings.json`, and for the "um"s the marks of a person. Run it on a computer that does nothing else, because other programs slow it down. Its last numbers are in [ADR-003](decisions/ADR-003-the-page-draws-a-film-and-an-engine-beside-workbench-makes-the-file.md).
- `pnpm measure:edges` needs the finished video tools and a folder of sounds whose words' edges are known. `python packages/video-engine/measure/edge-speech.py <voices> <folder> [annotations]` makes it: ten sounds of made voices (Kokoro-82M), clear, fast, with hardly a pause, beside a fan and very soft, and ten people of the AMI meeting corpus (CC BY 4.0). Keep the folder out of Git. Run it after a change of `quiet-points.ts` or of the speech program. Its last numbers are in [ADR-003](decisions/ADR-003-the-page-draws-a-film-and-an-engine-beside-workbench-makes-the-file.md).
- Failures found by the early check of 21 December and fixed with a test that failed first: the live `focus.spec.ts` outline of a Benevox list row (the test read the row's whole text, e5eb849), the width of the optional tools' "more" menu and Claude Code's Treg link click on Linux (unscoped console message styles, 768c9f8), the restart question's words in `update.spec.ts` (a9339e5) and a narrow tab strip on Linux (d22ee91). `update.spec.ts` on Windows was not run again after its fix.
- The mock's `check.mjs` verifies the two panes, product tabs, connection to the matching record, sample states, review decisions and offline launch.

## Parallel End-to-End Tests

Each end-to-end test has its own member with home, app data, ports and fake products, so project `e2e` runs its tests side by side, also the tests of one file. Its workers are a quarter of the logical processors, four on a computer with eight cores. Each test starts Electron, agents and shells, and with eight workers the starts took longer than the app's own checks may: the whole project took 22 minutes with 14 failures. With four it took 13 minutes, and its two failures were assertions that expected a quiet computer, which now wait for their state. `tests/electron-ready.ts` unpacks Electron once before the workers start, because each would otherwise unpack it into the same folder at its first start. The windows of side-by-side tests cover each other on one desktop, and Chromium stops drawing a covered window, its animation frames and size observers included, so `start` in `tests/e2e/workbench.ts` turns that off. The specs in `ALONE` of `tests/affected/map.ts` form project `e2e-alone` with one worker, which runs after `e2e` and never at the same time: they read which window has the keyboard focus, send real window input or measure Workbench's own time. Run the two projects in separate commands, as `pnpm test:e2e` and `pnpm test:affected` do. A new spec that needs the focus of the desktop belongs into `ALONE`. The native and live projects run one test at a time. The native project is `fullyParallel` with one worker, so `--shard` splits it by test and a release runs eight equal parts on eight computers. So does the container: all its windows share the one screen of `xvfb-run`, where only one of them has the keyboard, and a test that expects the focus fails beside another.

## Test Types

Windows native tests read and press real windows through `tests/native/window.ps1`. They need a signed-in desktop. Windows keeps one installation of the test package for each account, so only one checkout can run them at a time. `install` in `tests/native/windows.ts` names the folder, because an entry that a stopped run left behind would otherwise decide it.

## Common Patterns

- Open a tab with `openTab` in `tests/e2e/workbench.ts`. Wait until a tab is selected before you type, because the keyboard goes there only then.
- Playwright's keys never reach `before-input-event`. Press a key of the tabs with `pressTabKey`.
- Codex copies its last message to the clipboard on Ctrl+O. Never press it on Windows.
- Claude Code reads every `CLAUDE.md` above its folder, also for a throwaway member whose home lies in the real one's. Only send that to a model that the test plays itself.
- A start of the installed program may hand over to an updated version, which ends Playwright's own connection. `openProgram` in `tests/native/opened.ts` starts it like a shortcut does and connects through a debugging port that the new version keeps.
- A failed test in `update.spec.ts` prints the update record and its age, the versions, the running helpers, what the windows say and the app's log. The log also stays in the test's folder in `test-results/`.
- A page that opened to show an agent's change counts as the agent's. A test that plays the member there has to press something in the window first, or `RequestGuard` refuses its requests.
- A test that kills Workbench asks the agent for its tools first. Before that the fake agent ends by itself when Workbench goes, and hides one that would have stayed. On Linux a program that Workbench started holds copies of Workbench's own pipes, Playwright's among them, so one that stays also keeps `app.close()` waiting until the test's limit.
- Wait for the state a test needs, never for a time. Where the program itself waits long before it gives up, `shorten` in `tests/e2e/workbench.ts` cuts exactly that limit to two seconds until the function it returns runs. Workspace opens the first product's tab by itself, so a site that isn't served says there that it couldn't load. Look for an alert of the console inside the console. The limits in `playwright.config.ts` and `vitest.config.ts` only say when a test gives up, so they are long. Name a longer one where the product itself takes its time, and a shorter one never. On your own computer no test is repeated after it failed. GitHub and the container repeat it once, see **Retries** in [The Release Workflow](#the-release-workflow).
- To test something that has to happen while something else still runs, hold that with `holds`, `hold` of `RealmServer`, `stopClock` in `page.spec.ts` or a fake that doesn't answer, and then let it go. A delay is too short on a busy computer.
- A new control, menu or layer in the window belongs into `pointer.spec.ts`, which finds the controls of a screen by itself but has to open the screen first.
- Workbench ignores a press on another control within half a second in the same place, as the second half of a double click. A test that presses two controls in one place has to wait that long.
- A fixed wait is right only to show that nothing happens. Better wait for the end of what could still cause it, such as the program that was cancelled, or for Workbench to be gone.
- Resize with `resize` in `tests/e2e/workbench.ts`. Windows rounds the size on a scaled display, and forgets it when the window moves to a screen with another scale. A window outside of every screen stays 14 pixels too large.
- A process number counts only once the process did something that no other one can do. A helper that checks in holds the lock.
- Find a native window by the folder of its program, as `NativeWindow` does. Other copies of Workbench have windows with the same title. Press its buttons with the command their dialog expects, because Windows drops a click while another window is active.
- A native test takes the packaged program with `place` in `tests/native/windows.ts`, which copies it to where the installer would put it. `install.spec.ts` proves that the installer leaves the same files. Only `install.spec.ts`, `remove.spec.ts` and the removal in `update.spec.ts` run the installer, and `affected.test.ts` holds that list.
- The installer and the installed program get this computer's own PowerShell module cache, `MODULE_CACHE` in `tests/native/windows.ts`. A member without one looks through every module at each start. That took about 20 seconds on GitHub's runner, ten times for an installation with its removal, which was most of the 1.8 hours of the Windows native tests.
- End a native test with `cleanUp`, whatever happened in it. It ends the installer, uninstaller and Workbench of that test first.
- `host-messages.ts` in `tests/e2e/` sends the window what only a packaged app would hear, such as a waiting update. The tests with real input use it too. `holdMessages` there keeps the host's messages back, for a press that comes before the window heard of something.
- A word after `playwright test` filters by the whole path, the folder of the checkout too. Name the file with its ending, for example `focus.spec`.
- `expectLine` in `tests/e2e/line.ts` compares both halves of the line with the record and reads their colour from the page itself.
- Mentat draws an entry only after `PUT /me/selection` went through. A test that stops this request sees an empty page.
- Fuseki takes two new items with the same title for one repeated request. Give the second its title with an update.
- The Docker image can have any name. Use one of your own when another checkout runs its container.
- Never run an installed agent from a test, even with an isolated profile. Claude Code updates the program it was started from, and stopping it in the middle leaves the member without the command. Copy the program and set `DISABLE_AUTOUPDATER=1`.
- `claude mcp list` starts the programs of a profile when its folder is trusted. Read `claude plugin list --json` and the profile file instead.
- Never press Enter in a new Codex session on Windows. Its first question starts a setup that needs an administrator.
- Once an agent used a page, a guard listens with `onBeforeRequest`, `onCompleted` and `onErrorOccurred` of that product's session, and Electron keeps only one listener of each. A test that has to stop requests uses `onBeforeSendHeaders`, and one that times them `onSendHeaders` and `onResponseStarted`.
- `tests/e2e/speed.spec.ts` fails when Workbench's own part of a page action gets slow: with a fake site that answers and draws at once, the median of seven has to stay below 250 milliseconds for one step, and 600 for opening a record with the navigation contract, for showing a product tool's change with its refresh, and for opening a record with the router of a site without the contract. A fixed wait like the earlier 300 milliseconds a step breaks it. `tests/live/speed.spec.ts` names in each sample whether the live site took the contract or the fallback.
- `tests/e2e/navigation.spec.ts` proves that the contract's events cross from Workbench's own world into the page's world as strings and that the answers come back: a record opens and a tool's change shows in the same document. It also covers each fallback: a refused or unanswered event takes the router, a page without the attribute hears no event, a refused event without a router and a refused refresh load a new document, a redirecting page doesn't make Workbench wait for an answer, and another account always loads a new document. `navigation-script.test.ts` covers the ids, the string-only details and the time limit of the script itself.
- The fake agent stamps every answer with `asked` and `answered`, by the clock of the computer, which a page and the main process share.
- While anything listens to requests that a fake answers, Electron reports a redirected page with the status of the redirect. Real requests keep their own status.
- Read a terminal with `screen` in `tests/e2e/workbench.ts`. Find a point in it with `pointAt`, because a layer above the text takes the mouse.
- Chromium keeps its own files in the home folder on Linux. To prove that nothing was installed, use `installedByPublishers()` of `Computer`.
- A silent Windows uninstall returns code 0 before anything is removed, because the uninstaller continues as a copy of itself. Use `removeSilently` in `tests/native/windows.ts`, which waits for the result.
- Other checkouts may run their tests on the same computer. Compare startup tasks by exact name with `tasksNamed` in `tests/native/windows.ts`.
- Playwright keeps its pages focused, so `blur` never fires in a test. After Workbench refuses a navigation, Playwright waits for it forever. Press the control with `evaluate`.
- A click that stops at "performing click action" reached a page that gets no input. Start with `--enable-stats-collection-bindings` and read `statsCollectionController.getHistogram("Mojo.DirectReceiver.AdoptPipeResult")` in the page, and `MergePortalsResult` beside it. Anything but as many successes in both means that Chromium lost the way into that page. `page … of the window got no input` in the app's output means that Workbench noticed.
- `lockSettings` of `Computer` makes every save fail until the test unlocks them.
- A download ends a navigation with `did-stop-loading` alone.
- A new listener on `workbench.subscribe` first gets the host's whole state, and in the container that can take longer than what the test does next. Wait for it.
- Playwright empties `test-results/` on every run. Save screenshots in `artifacts/screens/`.
- Electron becomes ready only after its main module finished loading, so `main.ts` must not await the start.
- Never watch a running export through Playwright: it listens to the page's requests too and hangs on hundreds of megabytes.
- `parts.json` ties the engine to the video tools. After a change of either, make the tools anew, and in a dev profile remove and install them.
- Name the member's PowerShell with `POWERSHELL` in `tests/e2e/workbench.ts`: "PowerShell 7" where it is installed, as on GitHub's Windows runners, else "PowerShell".
- Root, and an elevated Windows administrator such as GitHub's runner, write past a folder's access list. A test that needs the system to refuse a write checks that first, with `writesPastBlock` of `Startup` or `writesAnyway` in `tests/contracts/agents.test.ts`, and skips.
- End a site's page by ending its renderer through the system, as `reload.spec.ts` does: Electron's own `forcefullyCrashRenderer` did nothing in GitHub's Linux container.
