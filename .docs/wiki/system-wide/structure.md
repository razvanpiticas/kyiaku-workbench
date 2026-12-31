# System structure

## Directory Layout

| Path | Holds |
| --- | --- |
| `apps/desktop/src/main.ts` | Entry of the packaged program. Passes the start on to an updated version if there is one. Otherwise starts the desktop, the helper when called with `--helper`, an agent's link to its session with `--session` on Linux and macOS, or the question of a typed agent with `--join` on Linux and macOS. The last two are never passed on |
| `apps/desktop/src/engine.ts` | Entry of [the video engine](architecture.md#video-editing), a process of its own beside the window. It hands every job to `packages/video-engine`, and starts itself again as a thread for each part of a sound |
| `apps/desktop/src/bootstrap.ts` | Desktop composition root, and the only one |
| `apps/desktop/src/composition/` | The parts of that root: what works without a window, the window, the sign-in and tool server of each product, the tools of one session, those of one routine's run and `editor.ts`, the video editor's part of this computer, with its answers to Benevox's page in `editor-answers.ts` and the console's tabs as it needs them in `editor-console.ts` |
| `apps/desktop/src/launcher/` | Workbench's own `claude` and `codex` for the tabs of the console, in C# for Windows and as a shell script elsewhere, the scripts that each shell reads after the member's own, and `link.cs`, the link of an agent's tool servers on Windows. The build puts them into `dist/launcher/`, which a package keeps outside its archive |
| `apps/desktop/src/usage-report.ts` | The analyst's `pnpm usage` command. It isn't part of the app |
| `apps/desktop/src/{domain,application,infrastructure,presentation,preload,renderer}/` | Layers described in the [coding standards](coding-standards.md#clean-architecture-layer-boundaries). The routines are the `routine*.ts` files of `application/` and `infrastructure/routines/`, see [Routines on this computer](architecture.md#routines-on-this-computer). The video editor's part is `application/editor/`, `infrastructure/editor/`, `presentation/editor-link.ts` and `preload/editor.ts`, the preload of Benevox's own pages, see [Video editing](architecture.md#video-editing) |
| `apps/helper/src/` | The helper in the same layers. It waits, and starts Workbench without its window at the time in `wake.json`. The desktop uses its `conversation` and `folder` exports to reach it, `conversation` for its sessions too, and `lock` for its versions. Both write files with its `whole-file` export |
| `packages/contracts/src/` | Zod schemas and types shared by every process |
| `packages/programs/src/` | Starting and ending outside programs, downloads that are checked by digest, and the failures of both. The agents, the desktop, the engine and packaging use it |
| `packages/video-engine/src/` | The [video engine](../subsystems/video-editor/architecture.md) reads, measures and transcribes files, lines up cameras, prepares and mixes sound, cuts people out, compares pictures and makes the finished files. It knows neither Electron nor the desktop |
| `packages/video-engine/measure/` | `person.ts` measures masks from local clips and photographs. Other measures include `pnpm measure:words`, `pnpm measure:edges` with `edge-speech.py`, which makes its sounds, and `pnpm measure:exports` with `test-projects.ts`, which says what lies on its films. `first-cut-recording.py` makes the recordings that Benevox's first cut is tried on, out of the texts in `first-cut-scripts/` (`first_cut_text.py` reads them, `drawn_pictures.py` draws the screen and the speaker). Both Python scripts take their speech from `made_voice.py`. They aren't part of the app |
| `packages/agents/src/` | Detection, verified installation, sign-in, the connection of a session and the unattended work of a routine for Claude Code and Codex, and setup of last30days and Treg in each agent's profile |
| `packages/products/src/` | Origin, sign-in realm and label of each product site, the client for its tool server, the only site requests an agent may cause, the projects that Workbench reads, the shapes of the `routine-runner` contract with its addresses, the names of the plugins' scheduler entries, the addresses that video editing and looks need, what only the member may do there, and how a record is addressed and found on a page |
| `packaging/` | Build, package, signing, release manifest and removal hooks. `release-plan.ts` plans a release's version, tag and notes, `release-files.ts` names every file of a release, and `linux/sign.ts` signs the Linux files with GPG, see [Channels and releases](architecture.md#channels-and-releases) |
| `packaging/bundles.ts` | How the page, the main process, the preload and the launcher are built, for `packaging/build.ts` and for the dev runner |
| `packaging/dev.ts`, `packaging/dev-hook.mjs`, `packaging/dev-e2e.ts` | `pnpm dev`: the page from Vite's server with hot reload, the main process and preload rebuilt on change, Electron restarted by itself, and e2e specs against that build. See [The Development Loop](testing.md#the-development-loop) |
| `packaging/video-tools/` | What the video tools consist of (`sources.ts`), their version, `pnpm video-tools`, which puts them together, the signature of their list, and the recorded sample |
| `packaging/person-tools/` | Pinned runtime and weights, licenses, archive build, signatures and release list for [cutting a person out](../subsystems/video-editor/systems/person-cutting.md) |
| `packaging/resources/licenses/` | Licenses of the fonts, voice model and Signalsmith audio libraries, installed beside Workbench |
| `packaging/csharp.ts` | Compiles Workbench's C# programs with the compiler that every Windows has, for the build and for their tests |
| `packaging/{windows,macos,linux}/install.ts` | Where each system keeps updated versions and how it unpacks one |
| `tests/` | Cross-package tests, fakes and recorded publisher data. Unit tests sit beside their source |
| `tests/affected/` | The map from source files to the Playwright specs that cover them, including `editor-map.ts` for video, and `pnpm test:affected`, which runs only what a change can affect |
| `.github/workflows/release.yml` | The only workflow: tests, packages and publishes each push to `main` and `dev`, see [The Release Workflow](testing.md#the-release-workflow) |

## Subsystem Index

| Subsystem | Paths | Responsibility |
| --- | --- | --- |
| [Video editor](../subsystems/video-editor/structure.md) | `apps/desktop/src/application/editor/`, `apps/desktop/src/infrastructure/editor/`, `packages/video-engine/src/` | Local media, scene windows, sound, inspection, optional person tools and export |

## Shared Directories

- `.impeccable/mocks/approved/workbench/` holds the [Focus workspace mock](../../../.impeccable/mocks/approved/workbench/index.html) for [KWB-2](https://fuseki.dev/dashboard/items/KWB-2). Its source, sample model and captures belong to the offline mock. The desktop application has its own architecture.
- `.dev/` is ignored. `pnpm dev` keeps its own profile, the fake world of `--fake` and the address of its running server there.
- `artifacts/` is ignored. It holds packages, test updates, generated installer hooks, test signing keys, test screenshots, a release's notes, the video tools (`video-tools/`), optional person tools (`person-tools/`), local inputs for the person trial (`person-sources/`), the recordings, songs and pictures that the tests and `pnpm measure:exports` make (`video-recordings/`), those that a first cut is tried on (`first-cut/`), the screens that `handing.spec.ts` read (`input-lines/`) and the settings and texts of `pnpm measure:words` (`measure-words/`), which hold what people said and never get into Git. `.gitignore` also keeps every `*.pem`, `*.key`, `*.p12` and `*.crt` out, because signing keys live only in the release environment.

## Root Configuration

- `pnpm-workspace.yaml` lists `apps/*`, `packages/*` and `packaging`. `.npmrc` shortens the pnpm store names because NSIS fails on paths over 260 characters.
- `tsconfig.json` type-checks everything at once. Imports name the `.ts` file, so Node runs the packaging scripts without a build.
- `node-pty` is the only package outside the desktop bundle, because it holds native code. `packaging/package.ts` ships it unpacked and with the files of one system.
- `eslint.boundaries.js` lists what each layer and package may import. It follows every import to its target. Of the code that it covers, only unit tests may import from `tests/fixtures`. `eslint.config.js` turns it on.
- [PRODUCT.md](../../../PRODUCT.md) describes the product context. [DESIGN.md](../../../DESIGN.md) defines the approved shell and how it frames product websites.
- `LICENSE` is the Apache License 2.0. `THIRD_PARTY_NOTICES.md` lists the fonts, voice model, Signalsmith Stretch, mock's libraries, video tools and optional ONNX Runtime and person models, which come under other terms.
- `.gitleaks.toml` extends gitleaks' default rules and allows only files that hold public values, each with its reason.
- `.fuseki/state.json` maps work items to approved mock paths. Impeccable stores shared design metadata in `.impeccable/`.

## System-Wide Naming Conventions

- Tool, action and status names on the wire come from `packages/contracts/src/setup.ts`. The tools a session offers come from `page-actions.ts`, `console-messages.ts` and `video-actions.ts` beside it. The questions of the video editor's link come from `editor.ts`, with `editor-files.ts`, `editor-values.ts`, `editor-scenes.ts`, `editor-sight.ts`, `editor-sound.ts`, `editor-exports.ts` and `editor-person.ts`. Labels are chosen in the renderer.
- Everything an installed Workbench owns by name comes from `packaging/channel.ts`: the channels test, dev (Workbench Dev) and production (Workbench), which share no name. Every release file is named by `fileStem` in `packaging/release-files.ts`, without a version, such as `workbench-win-x64.exe`.

## Special Directories

- `tests/fixtures/publishers/` holds release lists exactly as the publishers signed them. Git must not change their bytes.
- `tests/fixtures/routine-runner-v1.json` is the contract for routines, byte for byte the same in Mentat, Fuseki, Benevox and here. Git must not change its bytes, and a change is made in all four.
- `tests/fixtures/chip-stretch.h264` is what the page of Benevox drew and encoded on a video chip in this Workbench: two seconds of a made clock.
- `packages/video-engine/src/parts-version.ts` holds a digest over the files that make the parts of a video that are kept. Its test names them, and says the new value after a change of one of them.
- `tests/fixtures/editor-link-v1.json` is the contract of the video editor's link, byte for byte the same in Benevox and here. Git must not change its bytes, and a change is made in both, with its SHA-256 in both tests and the schemas on both sides.
- `packages/video-engine/src/sound-mix.ts` imports `sound-effects.ts` beside it. Both files and their cases in `tests/fixtures/sound-mix-v1.json` and `tests/fixtures/sound-effects-v1.json` have the same bytes in Workbench and Benevox. The preview and finished file use that code. Update the SHA-256 values in both repositories together.
- Every new source file and spec needs its place in `tests/affected/map.ts` or the video editor entries in `tests/affected/editor-map.ts`. `tests/affected/affected.test.ts` fails until it has one.
