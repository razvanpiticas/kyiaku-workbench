# Workbench architecture

## System Overview

- Workbench lets members direct a terminal agent across the product sites they use. The agent can gather evidence from several projects, operate the page beside the member and reveal a saved record. The member also chooses which of the products' routines run on this computer.
- **Status** — Workbench and Workbench Dev are released for Windows and Linux from GitHub, see [Channels and releases](#channels-and-releases). Built are setup checks, verified agent installation, sign-in to both agents, tabs for several interactive sessions at once, postponed setup, the optional tools last30days and Treg, product tabs with their sign-ins, each product's own tools inside a session as the account of its tab, tools for the page, showing saved changes in place, lists and questions of the agent in the console, the background helper, [the products' routines](#routines-on-this-computer) also while the window is closed, usage measures, updates and removal, and [this computer's part of Benevox's video editor](#video-editing), with the requests of its page to an agent in a tab. The code for macOS is written, not verified.
- **MVP** — [KWB-2](https://fuseki.dev/dashboard/items/KWB-2) supplies the desktop, guided setup and interactive controls. [KWB-3](https://fuseki.dev/dashboard/items/KWB-3) supplies the routines, the World scanner of Mentat's administrators included. Both must ship.
- **Later** — [KWB-4](https://fuseki.dev/dashboard/items/KWB-4) delivers a Benevox frame, element and message to the intended agent through a supported channel or text fallback.

## L1: System Context

```mermaid
C4Context
    title Workbench and its neighbours
    Person(member, "Member", "New or returning builder, marketer or video creator")
    Person(operator, "Platform administrator", "Runs Mentat's World scanner")
    System(wb, "Workbench", "Desktop with and without its window, and one helper per member")
    System_Ext(agent, "Claude Code or Codex", "Member account and model allowance")
    System_Ext(identity, "Identity providers", "Product and provider sign-in")
    System_Ext(products, "Mentat, Fuseki and Benevox", "Sites, project data, permissions, routines, starts and runs")
    System_Ext(tools, "last30days and Treg", "Optional research")
    System_Ext(alternates, "The products' plugins", "Entries in Task Scheduler or cron")
    System_Ext(distribution, "Release and publisher sources", "Signed releases and official tools")
    Rel(member, wb, "Directs and reviews work")
    Rel(operator, wb, "Chooses the computer of the World scanner")
    Rel(wb, agent, "Starts it in a tab, or for one start of a routine")
    Rel(wb, identity, "Starts sign-in")
    Rel(wb, products, "Displays pages, gives Benevox's editor the files of this computer, asks what is due, claims and ends starts")
    Rel(agent, products, "Uses authorized product MCP tools")
    Rel(agent, tools, "Uses connected tools")
    Rel(alternates, products, "Ask before each start of a routine")
    Rel(wb, distribution, "Verifies packages")
```

### External Integrations

| Owner | Direction | Exchange | Boundary |
| --- | --- | --- | --- |
| Mentat | Both | Evidence, segments, project routines and, for its platform administrators, the World scanner | Web, product MCP and product APIs |
| Fuseki | Both | Projects, work items, project routines and changes | Web, product MCP and product APIs |
| Benevox | Both | Channels, content, channel routines, [video editing](#video-editing) and later frame context | Web, product MCP, product APIs and the editor's link on its own pages |
| Identity providers | Both | Separate realm, agent provider and MCP consent flows | Supported authorization flow, system browser where required |
| Claude Code and Codex | Both | Interactive terminal, or one run of a routine without anybody there | Provider-supported profile and session configuration |
| last30days and Treg | Outbound | Agent skill or plugin, hosted MCP respectively | Verify profile, runtime and grants independently of spending |
| The products' plugins | Indirect | Routines started by an entry in Task Scheduler or cron | They ask the product before every start, as Workbench does. No dependency on the desktop |
| A collector named on this computer | Outbound | [Usage events](#usage-measures) | Off by default. Kyiaku's tracking service can't take them |
| Publishers and release host | Inbound | Official installers and signed updates | Validate publisher, platform, integrity and requested changes |
| GitHub Releases of `razvanpiticas/kyiaku-workbench`, behind kyiaku.com's update redirects | Inbound | Workbench's own installers, update archives and signed manifests | [Channels and releases](#channels-and-releases). The channel's release key and the digest decide, never the host |
| GitHub release `video-tools-<version>` of the same repository | Inbound | [The video tools](#video-editing) | Named by a signed list inside the program, checked by digest. Fetched only when the member installs them |
| GitHub release `person-tools-<version>` | Inbound | [Optional clip tools and photograph model](../subsystems/video-editor/systems/person-cutting.md) | The founder approves the download. Workbench checks the signed offer, available space, size and digest |

## L2: Subsystem Overview

```mermaid
flowchart LR
    person([Member])
    subgraph Desktop["Electron desktop, the routine part also without a window"]
        shell["Workspace UI"]
        host["Desktop host"]
        runner["Routine runner"]
        bridge["Session tools"]
        sites["Isolated product views"]
        desk["Video editor link"]
        scenes["Isolated scene windows"]
    end
    subgraph Local["Member processes"]
        terminal["Interactive agent in real shell"]
        worker["Agent of a routine"]
        helper["Per-user helper"]
        engine["Video engine"]
    end
    state[("Device settings, the routines' book")]
    sessions[("Realm partitions")]
    products["Product sites, MCP and APIs"]
    person --> shell
    shell <-->|"Typed IPC"| host
    host <-->|"PTY"| terminal
    terminal -->|"Session MCP"| bridge
    bridge -->|"Bounded CDP actions"| sites
    host -->|"View lifecycle"| sites
    host --> state
    sites --> sessions
    sites <-->|"Benevox's own pages: questions, events, files"| desk
    desk <-->|"Jobs, news"| engine
    desk -->|"Open with an explicit file map"| scenes
    sites <-->|"Private message ports"| scenes
    bridge <-->|"Local video tools"| desk
    desk -->|"One line or Escape, by the member's press"| host
    desk -->|"Project folder, code, transcript state and agent status"| products
    sites -->|"HTTPS"| products
    bridge -->|"Product MCP"| products
    host <-->|"Per-user IPC: status and stop"| helper
    helper -->|"Starts Workbench without a window"| runner
    runner -->|"Time to wake"| helper
    runner -->|"routine-runner: contact, claim, begin, end"| products
    runner -->|"One claimed start"| worker
    worker -->|"Product tools only"| bridge
```

### Subsystem Responsibility Matrix

| Part | Responsibility | Owns | Publishes | Consumes | Technology |
| --- | --- | --- | --- | --- | --- |
| Workspace UI | Terminal, setup, console messages, routines and device status | Transient view state | Member intents | Typed results and events | React, Vite, xterm.js |
| Desktop host | Shell, setup, realm sessions and process lifecycle | Profile references, device preferences and live session bindings | Narrow commands and status | Installed tool probes and user choices | Electron main, node-pty |
| Session tools | Show records in place, mediate visible-page actions and pass product tools on | Ephemeral session capabilities | Local MCP tools | Authorized session, selected view and the sign-in of each product's site | TypeScript, MCP, CDP |
| [Video editor](../subsystems/video-editor/architecture.md) | Give Benevox's page the local files, scene windows, export queue and approved tools. Dispatch requests between the page and the agent in a tab | File lists, project copies, code cache, export history, reusable parts and current work | Editor link, `kyiaku-media`, private `kyiaku-scene` origins, local tools | Confirmed member, requesting frame, session and project | TypeScript, Zod, Electron `protocol` |
| Video engine | Read and compare media, transcribe and align tracks, mix sound, cut out a person and make the finished files | Paths given by the desktop | Job progress, results and failures | Video tools and optional clip and photograph models | `utilityProcess`, ffmpeg, whisper.cpp, Signalsmith Stretch and ONNX Runtime |
| Product views | Render each eligible site | Realm-specific browser storage | Page readiness and focus targets | Product web content | Electron WebContentsView |
| Routine runner | Ask the products what is due, start one agent for each claimed start and report its end | The book: what each product said last | Contacts, claims and ends, the time to wake | Due times and starting texts of the products | Electron main, `routine-runner` over REST |
| Agent of a routine | Do the work of one start | An empty folder for as long as it works | Its report, through the product's tools | The starting text and the products' tools | Local Claude Code or Codex |
| Helper | Check in, and start Workbench without its window at the planned time | Its private folder: secret, lock, last check-in, time to wake | Availability | The time in `wake.json` | Per-user TypeScript process |

- One pnpm workspace builds two programs shipped together: the desktop, which works with and without its window, and the helper, which outlives both. The desktop starts a third process, [the video engine](#video-editing), when a video needs it. Page tools and video editing belong to the window. Why the helper runs no routine itself is in [ADR-001](decisions/ADR-001-workbench-runs-routines-without-its-window-and-the-helper-only-wakes-it.md).
- Shared contracts describe messages. Product adapters declare the realm, exact allowed origins, supported focus addresses and available capabilities. Agent adapters own detection, installation, authentication and launch for each provider.
- Add a product by registering its adapter and contract tests. Missing capabilities stay unavailable. A fourth product requires no change to the terminal, the routine runner or existing realms.
- Product services remain authoritative for records, memberships, method versions, which computer runs a routine, its starts and its history. Workbench keeps only local preferences and copies of what the products said last.

### Communication Patterns

| From | To | Pattern | Transport | Purpose |
| --- | --- | --- | --- | --- |
| Local UI | Desktop host | Async request and reply | Narrow preload API | Start a session, show a changed record or repair a tool |
| Desktop host | UI | Bounded stream | Typed events | PTY output, progress, failure and cancellation |
| Interactive agent | Session tools | Session-scoped request | Local MCP over stdio through a per-session bridge | Operate the visible site without exposing a debug port, and use the products' tools |
| Session tools | Product view | Targeted command | Electron debugger attached to the bound web contents | Inspect, capture, navigate, click, type, press, scroll, mark or outline, one step or several |
| Benevox's own page | Editor link | Questions, answers and events, version 1 | JSON through a preload of that view, and `kyiaku-media://` for bytes | Edit videos with the files of this computer |
| Benevox's own page | A hidden window for a program | One moment after another, each answered with its picture | A message port that Workbench hands over; the window has no other way out | Draw what an agent wrote without running it in the page |
| Benevox's own page | [Isolated scene](../subsystems/video-editor/systems/scenes.md) | A project file map, then the requested moment and the resulting picture | Private message port and `kyiaku-scene://` per opening | Read a scene's relative files while keeping the page and its credentials separate |
| Session tools | Editor link | Checked video tool calls and optional progress | Local MCP and the tab's own session | Add project files, request words and inspect or export a film |
| Editor link | Interactive agent | One line and Enter, or Escape, only by the member's press on the page | The pseudoterminal of its tab | [Ask it for something](#video-editing), or stop it |
| Editor link | Benevox | Report as the member, told again when it isn't heard | REST through the product's gateway with the token of its site | Say that an agent works, waits, or ended too early |
| Editor link | Studio | Project details, folder changes, source text and transcript status | Member-authenticated requests, with a run id for changes | Keep names and facts in the project while local media stay on disk |
| Editor link | Video engine | Jobs with news, each can be stopped, and one hears of its parts while it runs | Messages and ports of an Electron `utilityProcess` | Read, copy, write down and export |
| Desktop host | Helper | Request, reply and status events | Per-user named pipe on Windows or Unix domain socket on macOS and Linux | Control opt-in, check version and show last check-in |
| Helper | Desktop | Start of the installed program | `--background`, at the time in `wake.json` | Look for due routines while the window is closed |
| Routine runner | Product | Request and reply, every 4 minutes or sooner | REST through the product's gateway with the token of its site, `routine-runner` version 1 | Learn what is due, claim, begin and end a start |
| Agent of a routine | Product tools | Request of one run | The same link as a session's, to the products' tools alone | Do the work and file the report |

### Authorization and window isolation

- Distinguish the agent provider account and the product account in every readiness check. Each product has one sign-in, the one on its own site. The agent uses it through Workbench and never gets the token, a cookie or a credential itself.
- Act as the account that is signed in on the product's tab at the moment a request begins. Never finish a request that began as one account as another, and tell the agent when the account changed. Do not edit unrelated sessions or share the page bridge globally.
- Carry product, account, organization where applicable, project or channel, and stable entity ID through every result. Resolve ambiguous names with the member. Require an explicit target before copying information between projects.
- Product sites run in separate persistent [WebContentsView](https://www.electronjs.org/docs/latest/api/web-contents-view) partitions with sandboxing, context isolation and Node disabled. Reserve privileged preload functions for the local UI. The one exception is [the link](#video-editing) of Benevox's own pages, which are the only ones that may also fill the screen, for a video. Every other wish of a site for the computer is refused (`limitPermissions`). Hidden windows have fewer permissions. [Scenes and programs](#video-editing) run in sandboxes. A separate window [photographs a public page](#video-editing). Validate IPC senders and restrict navigation per the [Electron security guidance](https://www.electronjs.org/docs/latest/tutorial/security).
- Beside the member's own keys, only their press on a page of Benevox puts words into the tab of an agent or stops one, see [ADR-004](decisions/ADR-004-a-request-of-a-page-goes-into-an-agents-tab-by-the-members-press-alone.md).
- Issue page control only to an interactive launch. Bind each invocation to the initiating session, realm, visible document and current account. Invalidate stale handles on navigation, sign-out, tab replacement or session exit.
- Use the [Electron debugger](https://www.electronjs.org/docs/latest/api/debugger) internally. Expose bounded operations. Exclude arbitrary scripts, raw debugging commands, credential fields and identity-provider screens from page tools and screenshots.
- Workbench asks no question of its own about a change or delete. The agent's own permission questions in the terminal, as the member set them, decide whether a tool runs. Say with every tool whether it can take something away. Page text cannot grant consent.
- Keep provider and product secrets out of process arguments, prompts, event payloads, logs and telemetry. [An agent without anybody there](#routines-on-this-computer) gets no page tools, no terminal and no browser storage.

### Setup and distribution

- `Setup` in `apps/desktop/src/application/setup.ts` runs one operation per tool. A repeated request joins the running one. After a cancelled or failed step it reads the computer again, so the row shows what is really installed. Leaving skips that check. A copy opened while the last one still stops makes it start again once.
- `start` in `packages/programs/src/process.ts` starts every outside program. It stops waiting for output one second after the program ended, because a background program can hold it open. Every request to `codex app-server` ends when the step is cancelled or its time is up.
- Every row names what its tool needs. A signed-in Codex without a working `app-server` is ready without an account name.
- While a step runs, its button stays in place without effect and Cancel stands beside it. A double click therefore can't start and cancel the same step. Where a press closes a question or moves the page, `stray-press.ts` in the renderer ignores the second press of the double click when another control lies under the mouse by then.
- A step that is pressed while its row is being checked waits for that check and then runs.
- Cancel means no, also when the step ends at that moment. The helper is then taken back with `takeBack` and its row says "Cancelled". An installation or sign-in that was already finished stays, and the row shows it.
- Every adapter lists the actions it supports. The window names a row's next step, and offers a button only when the adapter supports it. An unsupported request fails explicitly.
- An installation needs a reviewed plan. The adapter reads the publisher's metadata again before it runs and stops when a checksum changed. It writes and removes a trial file in the install folder before any download. A start removes downloads that a crash left.
- Claude Code: the release list must carry Anthropic's signature, checked against a key kept in the source, and the program must match its checksum before it runs and after it is installed. Windows and macOS also check the platform signature.
- Codex: OpenAI's release host and GitHub must list the same checksums for the installer script and the package. Windows also checks the script's signature. The script starts the program it installs before it ends, so Workbench downloads the package and compares it with the reviewed checksum first. `runPublisherScript` in `packages/agents/src/codex/publisher-script.ts` then runs the unchanged script without a network and answers its downloads from those files. The release list it reads names only that package. What an earlier installation left in its place is removed first, because the script would start and keep it. The Linux Sigstore bundle is not checked.
- Codex signs in on OpenAI's page. Claude Code runs its own `claude auth login` in a terminal beside its row, because it may ask for a code. Only a new check makes an agent ready, never the exit code of its sign-in. Every visit to Settings checks the agents again. Continue keeps the last result until the new one is there, because a button that turns off under the member's press does nothing. The start itself refuses an agent that isn't ready.
- On macOS and Linux `apps/desktop/src/infrastructure/shell-environment.ts` asks the member's login shell for its whole environment. bash also reads `.bashrc` there. A `.bashrc` that ends bash or starts another shell in its place is ignored. When the login profile itself reads such a file, bash reads both again without its `exec` and `trap` commands, and what they said until bash ended counts. Checks and sessions use the same result, so an agent starts in the profile that was checked.
- `InputCheck` in `apps/desktop/src/infrastructure/input-check.ts` proves at every start that the window's page gets input before it shows a control. Chromium 156 passes input on inside the page's process through [a connection of its own](https://chromium.googlesource.com/chromium/src/+/refs/tags/156.0.8078.159/mojo/public/cpp/bindings/direct_receiver.cc). Now and then that connection never comes up while the process starts, and Chromium doesn't notice. The page draws, or not even that, and ignores mouse and keyboard until it is loaded again, so the check loads it again. Product sites have no such check: there the member presses Reload.
- The title bar moves the window through `-webkit-app-region`. Windows and Linux ask the window who gets a click before the page hears of it. Chromium goes through the elements in their order, the last one that names a region counts, and everything below an element takes its region over. A layer above the bar, such as the grain in `theme.css`, must therefore have `initial`, or it takes every click from the buttons. `none` there keeps the bar from moving the window.
- Publisher requests use their own in-memory Electron session, and so do requests to the products' tool servers. Product sites each use a persistent one.
- Chromium fetches a dictionary for its spell checker from Google as soon as a session exists, unless the system brings one. `ownSession` in `apps/desktop/src/infrastructure/own-session.ts` switches the checker off for Workbench's window and its own requests, so Workbench itself never asks for one. Product sites keep theirs, as in any browser, so opening one may fetch the dictionary of the system's language.
- The packaged program is also the helper, started with `--helper`. Builds of a released channel, dev and production (`released` in `packaging/channel.ts`), turn off `runAsNode` and the inspector. They also end at once with any switch that opens Chromium's remote debugging by port or pipe, because whoever uses it could press anything and read product sessions. `main.ts` checks that before it starts, hands over or restarts anything. Test builds accept both for Playwright.
- Windows installs per user with NSIS. Linux ships deb and rpm. `packaging/remove.ts` generates the hooks that end a running helper of any version and a Workbench that it started for a routine, delete the one login entry named in `packaging/channel.ts` and take every updated version along, and the video tools, copies, sample, unfinished exports and finished parts of [the video editor](#video-editing). On Windows they also delete the channel's link scheme from the registry. The routine's agent ends with its Workbench. A window that the member opened meanwhile stays theirs to close on Windows, and on Linux it ends too, because root can't see it. The Windows hook also ends a last program that electron-builder's own check misses. Windows holds a program's file for a moment after the program ended, and NSIS then leaves the file behind without a word. Waiting for the programs doesn't help, so the uninstaller deletes the folder again until the file is gone, for 30 seconds at most. Each channel's hooks name only its own folder and entry, so removing Workbench Dev leaves Workbench, and the other way round. macOS has an uninstall command in the app menu because deleting an app runs no code.

### Updates

The installed program is never changed. Each newer version is a whole app with its own helper, kept beside it. At every start the installed program picks the version that runs, so shortcuts and the startup entry always name the same file.

| System | Versions are kept in | Update file | Checked besides the manifest |
| --- | --- | --- | --- |
| Windows | `versions\` in the installed folder | zip | Authenticode signature of the program, only when the channel's trust names a signer. Released Windows builds are unsigned for now, so they name none |
| Linux | `~/.local/share/<command>/versions/` | tar.gz | Nothing more. Linux programs carry no signature |
| macOS, never run | `~/Library/Application Support/<app id>/versions/` | zip with the whole bundle | Apple team of the bundle |

- **Release** — `packaging/release.ts` signs a manifest with the version, system, architecture, helper protocol and SHA-256 of the file, its size and the size of the program inside. `<command>-<system>-<architecture>.json` on the release host always names the newest one.
- **Trust** — Packaging writes the release host, the public key and the expected program signer into `release-trust.json` inside the app. Test, dev and production builds trust different keys, so a manifest of one channel never verifies in another. A test build accepts one untrusted certificate by its thumbprint. A trust without a signer skips the program's own signature on Windows and Linux; the signed manifest and the file's SHA-256 still decide. macOS refuses such a trust, because it starts no unsigned program.
- **Download** — `Updates` in `apps/desktop/src/application/updates.ts` looks at every start and every four hours. It ignores a version that isn't newer. `SignedReleases` checks the manifest's signature, and `SignedDownload`, which the video tools use too, the file's checksum before it unpacks anything. It unpacks from inside the version's folder, because Windows' own `tar` can't open every member's home folder by path. Then it checks the program's own signature where the trust names a signer, and only then asks the new helper for its version. `isNewer` in `apps/desktop/src/domain/versions.ts` orders `0.1.5-dev.42` before `0.1.5-dev.43`, and both before `0.1.5`. A version with any other suffix is never newer.
- **Disk space** — The download starts only if the file, the unpacked program and 256 MB more fit on the disk. A host can't send more than the signed size. Whatever goes wrong, also when Workbench closes in the middle, the files of that version are removed at once. A disk that others fill meanwhile is named as the cause too, even when it can't take the record. Choosing and starting a version writes nothing, so a full disk doesn't stop it.
- **Restart** — `Restart` in `apps/desktop/src/application/restart.ts` starts at once only if that ends nothing. Otherwise the window first names every open tab, an agent whose start is still checked, a routine that runs here, the lists of saved changes, a step of the setup or the helper's start that would be cancelled, an agent that updates itself, the download of the video tools and every video that is made or waits. What is [made ahead](#video-editing) of a video isn't named: whatever of it is whole is there again after the restart. The member accepts exactly that list. Anything that came later asks again. An agent's own update goes on without Workbench, and until it is done the new window can show that agent as missing. The lists of changes live only in the window, so they go away, while the changes stay saved in their products. A page's unsaved text isn't checked.
- **Record** — `bundles.json` beside the versions names the one that runs, the one that waits for a restart and the one that failed. A download counts as failed until it is complete, so closing Workbench in the middle shows "Update failed". Retry is the member's choice, and it also counts while a check is still waiting for the release host. A newer release is fetched by itself.
- **Log** — An updated version writes its log where the installed program writes its own. Workbench's own fixed words appear in it. Any other error is named only by its code or kind.
- **Trial** — `passOn` in `apps/desktop/src/infrastructure/updater.ts` tries a waiting version at the next start, unless a newer package was installed by hand. It ends the old helper, by its program file if the helper doesn't answer, keeps a copy of the settings and starts the new app with a hidden window. If the settings can't be copied or the helper can't be ended, nothing is tried and the version waits for the next start. The new app marks itself proven once its page said that it shows the state it was sent and, with background routines on, its helper answered. The record changes only then. The mark in the version's folder counts more than the record, because a full disk can refuse the record for many starts. Until it is proven, a version opens no product site, its first tab included, asks no site who is signed in, runs no routine and reports no use.
- **Way back** — If the new app ends, or isn't proven after 90 seconds, the installed program stops it and every program that runs from its folder, restores the settings and starts the previous version. A helper that answers nobody is ended this way too. When the installed program once runs although a newer version is proven, that version stays and is offered for the next restart. Only a proven version that the system can't start is downloaded again. After a power cut the next start does the same. Removing a version's files first ends what still runs from them.
- **Repeated starts** — A lock beside the record lets one start at a time choose or try a version. Only its holder may ask for Electron's single-instance lock, so a second click during a trial can't turn the new version away. A start without a window never tries a waiting version, and gives way while one is tried. The helper asks again.
- **Helper** — The startup entry stays as it is. A window that finds no helper, or one of another version, starts its own when the member has turned it on.
- **Copies** — The installed program stays on disk as the way back and as the stable address. It never runs as a second helper, because it passes that start on too.
- **Linux sandbox** — Ubuntu 23.10 and later let Chromium build its sandbox only for paths named in an AppArmor profile. The package's profile names the installed program and the versions folder in every home. A custom `XDG_DATA_HOME` is ignored for that reason. No machine with this restriction was available, so only the profile's syntax is checked.
- **Limits** — "Installed apps" on Windows and the package manager on Linux keep showing the version that was installed by hand. Settings shows the one that runs. A kernel without user namespaces needs the installed package's setuid sandbox, so there an update fails its trial and the installed version stays.

### Channels and releases

`packaging/channel.ts` names everything an installed Workbench owns. The build fixes the channel from `WORKBENCH_CHANNEL`, so a program can't change it at run time. No two channels share an app id, name, command, startup entry, link scheme or update address, so Workbench Dev installs beside Workbench with its own folder, data, startup entry, command, links, release key and updates.

| Channel | Product name | App id | Linux command | Startup entry | Link scheme | Released | Update address |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `test` | Workbench Test | `com.kyiaku.workbench.test` | `workbench-test` | `com.kyiaku.workbench.test.helper` | `kyiaku-workbench-test` | No, local only | `https://release.test`, reserved by RFC 2606 |
| `dev` | Workbench Dev | `com.kyiaku.workbench.dev` | `workbench-dev` | `com.kyiaku.workbench.dev.helper` | `kyiaku-workbench-dev` | Yes, pre-release | `https://kyiaku.com/workbench/updates/dev/` |
| `production` | Workbench | `com.kyiaku.workbench` | `workbench` | `com.kyiaku.workbench.helper` | `kyiaku-workbench` | Yes | `https://kyiaku.com/workbench/updates/` |

- **Where releases come from** — `.github/workflows/release.yml` publishes a production release on every push to `main` and a Workbench Dev pre-release on every push to `dev`, both as GitHub releases of `razvanpiticas/kyiaku-workbench`. It publishes nothing unless the tests the change affects pass. The jobs are in [The Release Workflow](testing.md#the-release-workflow). The repository is open source under Apache 2.0 (`LICENSE`); `THIRD_PARTY_NOTICES.md` lists the fonts, the mock's libraries and the video tools, which come under other terms.
- **Versions** — `planRelease` in `packaging/release-plan.ts` takes the major and minor from `apps/desktop/package.json`. Patch is the highest production patch of that major and minor plus 1, or 0. Production is tagged `v<version>`, such as `v0.1.5`. Dev is `<next production version>-dev.<run number>`, such as `v0.1.5-dev.42`. Only tags `vM.m.p` count as production. The last one is the base of the tests and the release notes, and before the first release it is `release-baseline`. A declared version older than the last release fails the plan. `releaseSchema` in `packages/contracts/src/release.ts` accepts only `M.m.p` and `M.m.p-dev.N`.
- **Update addresses** — `Channel.updates`, written without the trailing slash, is the release host in `release-trust.json`. An installed app reads `<updates>/<command>-<system>-<arch>.json`, and the manifest names its archive at `<updates>/<file>`. kyiaku.com answers both with a redirect, from that site's own repository: `/workbench/updates/<file>` to `https://github.com/razvanpiticas/kyiaku-workbench/releases/latest/download/<file>`, and `/workbench/updates/dev/<file>` to the file in the newest Workbench Dev pre-release. A release published between the two requests fails the digest check, because the manifest signs the digest. `WORKBENCH_DOWNLOADS_URL` overrides the address when packaging; the container's released build uses it to stay at `https://release.test`.
- **Signing** — `loadSigning` in `packaging/signing.ts` makes a throwaway key pair for the test channel. A released channel reads its release key from `WORKBENCH_RELEASE_KEY_FILE` only, the dev and the production key apart.
  - **Windows** — Signed only when the release environment sets `CSC_LINK`; then `CSC_KEY_PASSWORD` and `WORKBENCH_PUBLISHER` are required and the trust names that publisher. Without it the NSIS installer and the program are unsigned and the trust names no signer. The updater still requires the signed manifest and its digest.
  - **Linux** — Always signed with the GPG key "Kyiaku Workbench Releases", named by `WORKBENCH_GPG_KEY` with its passphrase in `WORKBENCH_GPG_PASSPHRASE_FILE`. `signRpms` in `packaging/linux/sign.ts` signs each rpm inside the package, before its manifest, because that changes its bytes. `detachSign` writes an armoured `.asc` beside every deb, rpm, update archive and update manifest. `dnf` and `rpm -K` check the rpm against the imported key, and `gpg --verify` the rest against `workbench-release-key.asc`. The updater itself checks only the manifest's signature and the digest.
  - **macOS** — Not released. A build needs `WORKBENCH_APPLE_TEAM`, and the updater refuses a trust without a signer.
- **Release files** — `releaseFiles` in `packaging/release-files.ts` lists exactly what a release holds, and `fileStem` names each build without its version, so `releases/latest/download/<file>` always gives the newest one. Production holds 23 files; Workbench Dev the same with `workbench-dev` in place of `workbench`:

| Kind | Files |
| --- | --- |
| Installers | `workbench-win-x64.exe`, `workbench-win-arm64.exe`, `workbench-linux-x64.deb`, `workbench-linux-arm64.deb`, `workbench-linux-x64.rpm`, `workbench-linux-arm64.rpm` |
| Update archives | `workbench-win-x64.zip`, `workbench-win-arm64.zip`, `workbench-linux-x64.tar.gz`, `workbench-linux-arm64.tar.gz` |
| Update manifests | `workbench-win32-x64.json`, `workbench-win32-arm64.json`, `workbench-linux-x64.json`, `workbench-linux-arm64.json` (from `latestManifest` in `packaging/release.ts`) |
| GPG signatures | `<file>.asc` for each Linux deb, rpm, archive and manifest: eight files |
| Key | `workbench-release-key.asc`, the public GPG key |

- **Video tools** — They have a release of their own, `video-tools-<version>`, neither the latest one nor a pre-release, because the sites and installed copies look for Workbench among those. Both channels offer the same files, each with its own signature. It holds an archive and its `.json` for each of the four computers, and the source code of ffmpeg, of every library inside it and the scripts that built them: 11 files. A version is made once. Its tag stands at the commit that it was made from, and `packaging/video-tools/find-release.sh` stops a release whose `sources.ts`, sample or licence texts differ from it under the same number in `version.json`.
- **Person tools** — Each release list signs two roles separately. The platform-specific archive supplies the runtime, clip models and model notices. All four lists refer to one photograph model. The release step compares its size and digest across lists before publishing it once as part of `person-tools-<version>`.
- **Limits** — No macOS release, and Windows shows its warning for an unsigned program until a certificate is given. No apt or dnf repository, Microsoft Store or winget.

### Background helper

The helper only waits, checks in and starts Workbench without its window when a routine may be due. `apps/helper` has no code that starts an agent or knows a routine, see [ADR-001](decisions/ADR-001-workbench-runs-routines-without-its-window-and-the-helper-only-wakes-it.md).

- **Turning on** — `Presence` in `apps/desktop/src/application/presence.ts` registers the startup entry, runs it and waits for the helper's answer. Only then does it save the consent in `settings.json`. A failed or cancelled start takes all of it back, even when Cancel arrives just after the start ended. A helper that was on before stays on. Why it failed stays on the page until the member asks again, also when Settings checks the helper in the meantime.
- **Turning off** — The startup entry goes first, then the helper ends. The last check-in moves to `settings.json`.
- **Startup entry** — `apps/desktop/src/infrastructure/login-registration.ts` uses a Task Scheduler logon task on Windows, at normal priority and started even while the last helper is still ending, a LaunchAgent on macOS and XDG autostart on Linux. A new autostart entry replaces the old one whole, so a full disk can't empty it. A copy run from source gets its own entry name.
- **Launch** — Windows and macOS start the helper themselves. On Linux a plain child would keep the desktop's open files, so the program starts itself again through Electron's `app.relaunch`, which closes them.
- **Private folder** — `helper/` in the app data folder exists only while the helper is on. It holds the shared secret, the lock, the last check-in and the time to wake. The helper ends when the folder or its own secret is gone, at the latest with its next check-in. A damaged secret counts as none, so Stop and Enable still work.
- **One helper** — Node has no file lock, so `apps/helper/src/infrastructure/lock.ts` holds an exclusive SQLite transaction with its journal in memory. Taking it writes nothing, and the system releases it when the process ends.
- **Conversation** — Node can't name the account behind a pipe or socket. Both sides prove that they know the secret with a fresh random number each. A stranger gets one random number.
- **Availability** — An answer means available, a closed address means unavailable. A helper that says nothing counts as available for 90 seconds after its last check-in. It checks in every 30 seconds.
- **No window** — `main.ts` never lets Electron get ready in helper mode, so Chromium doesn't start. An idle helper takes about 55 MB.
- **Waking** — `wake.json` in the private folder holds one time, and nothing about a routine. The desktop writes it after every contact with the products and removes it when no routine runs here. `apps/helper/src/application/wake.ts` looks at it every 30 seconds and then starts the installed program with `--background`. It never starts a second one while the first lives, and ends after three failed starts in a row, for example because its desktop session ended.

On Linux, package removal looks only in `~/.config/autostart`. A member with another `XDG_CONFIG_HOME` keeps an entry that starts nothing, because `TryExec` finds no program.

### Routines on this computer

A **routine** is recurring work that a product keeps: a schedule in its own time zone and instructions for an agent. The product works out when it is due, lets one computer run it, holds every start and keeps the history. Workbench asks, runs the member's agent and tells what became of it.

| Word | Means |
| --- | --- |
| Computer | A copy of Workbench, or a product's plugin with its entry in Task Scheduler or cron. The plugin on the same computer counts as another one |
| Start | The product's record of one scheduled time, catch-up, **Run now** or run by name in a session, also of a time that nothing ran. One scheduled time has one start, whoever asks |
| Catch-up | One start that makes up for every scheduled time missed before it |
| Session | An agent that the member asked for a routine by name. It needs neither Workbench nor a chosen computer, and takes no scheduled time |

**The contract with the products** — `RunnerLine` in `apps/desktop/src/infrastructure/access/runner-line.ts` speaks `routine-runner` version 1 with each address in the product descriptors' `runners`, as the account on the product's tab. The shapes are in `packages/products/src/routine-runner.ts`. `tests/fixtures/routine-runner-v1.json` holds every shape, refusal, limit and clock rule. Mentat, Fuseki and Benevox keep the same bytes, and each repository tests their SHA-256. A product whose server is older is named, and starts nothing here.

| Request | For |
| --- | --- |
| `GET routines` | Every routine with its next time, its computer, what it does now and what came of it last |
| `PUT` and `DELETE routines/{id}/runner` | Turn it on, on this computer, or off. `replaces` names the computer that the member agreed to take it from |
| `POST contact` | Say what runs and waits here and what couldn't start. Hear what is due, the next times, which starts this computer still holds and which have to stop |
| `POST routines/{id}/starts` | Claim one start: `Scheduled`, `CatchUp` or `RunNow`. The answer holds the text that the agent begins with |
| `POST starts/{id}/begin` | Said before the agent starts, so one start never has two agents |
| `POST starts/{id}/end` | How the agent ended |

- **Refusals** — The product answers with one sentence, which the row shows as it is, and a reason: `Off`, `RunsElsewhere`, `AlreadyRunning`, `AgentBusy`, `AgentPaused`, `TimeTaken`, `NothingDue` or `AlreadyBegun`.
- **Without a window** — `createCore` in `apps/desktop/src/composition/core.ts` holds what works without one: the sign-ins, the lines to the products, the agents and the routines. `openWindow` in `window.ts` beside it adds the rest. `Lifetime` in `apps/desktop/src/infrastructure/lifetime.ts` keeps one program. It opens the window in the same process when the member asks, and ends once neither a window nor a routine needs it.

**On the page**

- **Tabs and projects** — `RoutineTabs` in `apps/desktop/src/renderer/routine-list.tsx` makes one tab for each product among the event's sources, and puts its routines under their projects by the `project` of the row, whose id keeps two of the same name apart. One for all projects, or for none, has no `project`. `routinesPer` in the product descriptor says whether the product calls it a project or a channel. `routine-groups.ts` beside it decides what needs the member: a question, a time missed for want of a sign-in, or a failed last run of a routine that is on here. `RoutineNews` lists those and what runs, of every product, above the tabs.
- **Choosing** — `Routines` in `apps/desktop/src/application/routines.ts` lists every product's routines and asks the product to run one here, or nowhere. One that runs elsewhere moves only from the computer that the member read about, and until the product says so the other computer runs it. A move without an answer is looked for in the list before it counts as failed. `RoutineLists` in `routine-lists.ts` beside it reads the lists and makes the changes. The page asks when it opens and every 30 seconds while it is on screen.
- **What is missing** — The panel names what keeps a routine from running here: background routines, the agent, its version, or the sign-in to the product. `useFinishingSetup` in `apps/desktop/src/renderer/finish-setup.ts` leads to that row in Settings and opens the panel again once the row is ready. The routine stays off until the member turns it on.
- **The plugin's entry** — Once a routine runs here, `SchedulerEntries` in `apps/desktop/src/infrastructure/routines/scheduler-entries.ts` removes the entry that the product's plugin made on this computer: the crontab line, or the tasks and their script, by the names in the product's descriptor (`pluginEntry`). The three plugins write them in `cli/lib/schedule-cron.mjs` and `schedule-task-scheduler.mjs`, so a name changes there and in the descriptor together. Nothing else in the scheduler is touched, and a crontab that can't be read is never written. `OldEntries` in `apps/desktop/src/application/old-entries.ts` keeps why an entry stayed, which the row says. The product refuses whatever it still starts.
- **Run now and Stop** — **Run now** starts at once beside the scheduled one, on or off, and needs no helper: the program stays until it ended. It leaves the routine's times alone. A routine reads "Running since" with **Stop** while an agent of this Workbench works on it, and "Running on" that computer while the plugin beside it does. Stop ends the agent and tells the product that the member did it. "Waiting for you" leads to the question in the product's inbox, whose address the product names.
- **One for all projects** — The row of such a routine, today Mentat's Environment Scanner, names them in `projects`. The panel says them under "Scans" before the member turns it on, and while it covers none it can't be turned on. `RoutinesNow` in `apps/desktop/src/application/routine-now.ts` works on one after another, each with a start and a report of its own. Stop also ends the projects that wait behind: those of a Run now are never claimed, those of a scheduled time are claimed and ended as stopped, because the product has a time for each.
- **Administrators only** — An address with `adminOnly` in its descriptor, today that of Mentat's World scanner, is shown to nobody whom it refuses, not even as refused. While the member works as another account, its rows stay as long as the site keeps the administrator's account signed in and its routine runs here. A 403 at a contact ends its agent and takes its rows and its booking away. [Mentat](https://fuseki.dev/dashboard/items/MEN-18) owns the scanner and decides who may run it, where and when. Members read published results only. How a scan works is read from Mentat by the administrator's agent and never enters this public repository; `tests/contracts/public-source.test.ts` keeps its names out.

**Behind it**

- **Contacts** — `RoutineRunner` in `apps/desktop/src/application/routine-runner.ts` asks each product with a routine of this computer what is due: every 4 minutes, every 2 while one runs, every minute while one waits, and at the next due time (`domain/wake.ts`). The next contact goes into `wake.json` for the helper. A product is also contacted while a Run now works there. `RoutineContacts` in `routine-contacts.ts` beside it holds that conversation and keeps the book right.
- **One at a time** — One scheduled routine runs at a time, the earliest due first, and the products hear at once which one the others wait for. The row says it from what this computer knows when its product keeps no place for that, as the World scanner's doesn't. One whose agent is busy elsewhere steps aside and is asked for again.
- **Never twice** — A claim without an answer is made again with the same key, so it is the same start. `RoutineJobs` in `routine-jobs.ts` holds the claimed starts whose agents work, and tells each product how its start ended, again if it didn't hear. After a restart Workbench ends the starts that were running as failed and runs none of them again.
- **The book** — `RoutineBookFile` in `apps/desktop/src/infrastructure/routines/routine-book.ts` keeps what each product said last in `routines/book.json`, so the rows stay while nobody is signed in and a start without a window knows whom to ask. It gives access to nothing.
- **Another account on the tab** — A routine stays in the book as the account that turned it on, and runs as that one, also while the site works as another: see [the account in use](#product-sites-and-the-account-in-use). A switch ends no run and misses no time.
- **Signed out** — The first time that comes while that account isn't signed in on the site at all is kept as not started, and the row asks for the sign-in. The product hears of it afterwards, says the same of every later time, and offers one catch-up.
- **Paused** — While background routines are off, nothing starts at its time and the products are told so, until they heard it. Run now still works.
- **The agent** — `UnattendedAgents` in `apps/desktop/src/infrastructure/routines/unattended-agents.ts` starts the member's own Claude Code or Codex once for each start, in their own profile and an empty folder that goes afterwards. It asks nobody for permission, and what it would still ask is refused. `unattended.ts` of each agent in `packages/agents/src/` holds the arguments, and the first version of Claude Code that knows them. Codex may write in its folder and reach the web. A service that costs balance, today Treg, is switched off unless the routine's instructions name it. The agent doesn't outlive Workbench, whose tools it needs, even when Workbench is killed: Windows sees to that, and elsewhere a small watch in its process group reads a pipe that only Workbench holds (`endsWithUs` in `packages/programs/src/process.ts`). On Windows an agent behind a command file, as npm installs it, still goes on by itself.
- **Its tools** — `serveRun` in `apps/desktop/src/composition/run-server.ts` gives it the tools of each product that the member is signed in to, each as one account for the whole run, and none that sees or moves the page, the tabs or the terminal.
- **Leaving** — The running agents end and their products hear why. Then each site's cookies are written to the disk, after an answer that is still on its way, because it may renew the sign-in.

### Product sites and the account in use

- `RealmAccess` in `apps/desktop/src/application/realm-access.ts` decides what a tab may show. `RealmViews` reports which page opened, and `landingOf` in `packages/products` reads the product's answer from its address: its content, its sign-in, or a page without access. Nothing in the page itself is read.
- The keyboard reaches a page after its tabs and Reload. The slot under the page is the stop that hands the keyboard to the page through `enterSite`, and F6 in the page gives it back to the product's tab.
- Every product has its tab from the start, also without a sign-in. Its mark and name are gray until the product confirmed the member, and gray again once nobody is signed in there. Such a tab shows the site's own public landing page, where the member signs in. Workbench has no sign-in screen of its own.
- A tab that nobody looked at loads nothing. When one opens for the first time, `RealmMemberships` asks the product who is signed in. A member gets their own first page, and anybody else the landing page. The landing page counts as signed in too as soon as the product confirms the member there, because some sites come back to it after the sign-in.
- `settings.json` keeps the size of the terminal text as `textSize` (smallest, smaller, standard, larger or largest, the schema version stays 1). A file from before the sizes says `large`: `FileSettingsStore` reads true as Larger and false as Standard, and the next change writes `textSize`. `settings.json` names the products the member is signed in to. A start asks each of them before its page opens. A sign-in that ended leaves the landing page in its tab and is taken off that list. An opened project of the video editor stays instead (`keepsWork`, `isProjectPage` in the descriptor): it keeps what the member did and offers the sign-in itself, and the next look at the tab asks again. A lost connection takes nothing away, and Reload or the tab itself tries again.
- One of the product's own administrators, whose token names the realm role `platform-admin`, is admitted without an organisation. An account with neither is refused.
- A product's token can outlive the membership, so its site may still open for a removed account. After every sign-in the page stays hidden, and isn't counted or saved, until the product confirmed the member. Without an answer it stays hidden and offers Reload.
- Somebody who never signed in can get an error in place of the sign-in. Workbench names it, and Reload lets the product decide again.
- A revoked membership closes the view and deletes everything the site kept on this computer. Then the landing page opens under the words "Access denied", so the next sign-in starts with the form.
- If `settings.json` can't be written, the window says that a tab may stay gray after a restart. Choosing the tab tries again.
- The check uses the site's own session token, see [the account in use](#product-sites-and-the-account-in-use) below. Workbench also reads the account's name for Settings and its identifier, which leaves only as a pseudonym in [usage measures](#usage-measures). It runs again after every page load and when a tab is chosen. Only `hasTenant: false` or status 403 counts as denied. Status 409 counts as admitted, because a site can open for an organisation that its membership service can't name. Any other refusal counts as no answer.
- A page that shows nothing for 30 seconds counts as interrupted. A server error is named instead. Reload asks again for the same address, and "Go to home page" leaves a page that stays broken. A sign-in starts over, because a page that answered a form can't be loaded again.
- Google and GitHub don't sign a member in inside another program. Workbench stops those buttons before the realm sees them, so the form on screen keeps working, and offers the member's own browser. Products have no way to hand that session back, so the tab stays signed out.
- **One sign-in** — An agent has no access of its own. `SiteAccess` in `apps/desktop/src/infrastructure/access/site-access.ts` asks the site's session address who is signed in, with the cookies of the tab. The site's own pages ask the same address, and the site renews a token there that is about to end. So this needs no page, no open or visible tab and no timer of the site, also after the computer slept. Nothing in a page is read.
- **Where the token is** — Only in that object, in the main process. It goes to the same product in a header, and never to the disk, the log, a command line, an agent, a tool server or a page. The tokens last 300 seconds, and one is used until 30 seconds before its end by the product's own clock.
- **A switch** — Before every request Workbench compares the site's cookies with those that its token came with. Any difference means a sign-in, sign-out, switch or renewal, and the site is asked again. It compares every cookie that the site hides from its pages and knows no name of one. A page that loads renews the sign-in several times at once, so a call in that moment waits until it has come to rest, usually well under a second.
- **A switch at the same moment** — The site's answer sets the renewed sign-in as a cookie, and would put the old account back when the member switched or signed out meanwhile. `ElectronRealm` in `views/site-session.ts` therefore keeps the cookies of such an answer only while the old ones are still there, and doesn't use the answer otherwise.
- **A routine's own account** — The sites keep up to five accounts signed in and work as one of them. `SiteAccess.pass` with an account's id gives the access of that one, also while the site works as another. `ElectronRealm.borrow` in `views/site-session.ts` copies the site's cookies into a session of its own in memory, switches the account there over the site's own address (`accounts` in the product's descriptor), reads the access, switches back, and puts the renewed sign-in of the borrowed account, and nothing else, into the site's cookies: the one before it counts once. No page sees it and the tab's account stays. One is borrowed at a time. Only routines do this. A session in the console still acts as the account on the tab, and an account that the member signed out is gone for routines too.
- **How long a sign-in lasts** — The sites end one after 30 days without use, here and in a browser. It says who the member is, not what they may do: a product asks before every change whether the organisation's plan allows it. While its window is open, Workbench asks each signed-in site every 30 minutes, so a tab that was never opened doesn't end it. While the window is closed, the contacts for routines keep the sign-in of the products whose routines run here. A computer that was off for some nights is still signed in, and the first question after it renews the access. After 30 days it has to sign in again. An account that a product blocked is out at the next renewal, a few minutes later at most.
- **Settings** — One row for each product, the same for both agents, names the account on the product's tab or says that nobody is signed in. Its button opens that tab, at the site's own sign-in if nobody is. An earlier version kept an access for each agent in `access/`. A version that proved itself deletes that folder.
- The sign-ins of the sites themselves are cookies, and Chromium keeps them. `packaging/package.ts` turns on [cookie encryption](https://www.electronjs.org/docs/latest/tutorial/fuses#cookieencryption), so a package protects them the way any Chromium browser does. With a missing or locked keyring on Linux that is [a key that everyone knows](https://chromium.googlesource.com/chromium/src/+/refs/tags/156.0.8078.159/components/os_crypt/async/browser/posix_key_provider.cc), so they are only as protected as there. A copy run from source keeps them readable.

### Optional tools

- last30days and Treg live in one agent's profile. `ProfileTool` in `packages/agents/src/profile-tool.ts` runs the actions each one has. An installation in one profile never holds back the other profile.
- last30days is pinned to a commit in `packages/agents/src/last30days-plugin.ts`. Change the version and the commit together, after checking the new release with both agents.
- The publisher's list for Codex names no version, so `codex plugin marketplace add --ref` still installs the newest code. Workbench writes its own small list to `CODEX_HOME/workbench/last30days` with the commit, and Codex checks it.
- A last30days check asks the engine for `--help` and `--preflight` only. `doctor --json` contacts live sources since version 5, so never use it. `--preflight` runs only when `--help` names it, because an older engine could take it for a topic.
- Claude Code leaves its unfinished download behind when it is stopped. A failed or cancelled installation clears it from `plugins/marketplaces`.
- Scanner compatibility means that the engine has every option Mentat's scanner requires. It says nothing about a real scan.
- Treg is connected with `treg:catalog` and `treg:read`. `treg:call` spends the balance and is never requested. Workbench first reads Treg's public metadata and stops when the two free permissions aren't offered.
- Claude Code gets the permissions in its server entry and signs in within a terminal beside the row. Codex returns the authorization address, and Workbench opens it only when it asks for exactly these two.
- Reading the Treg row sends a saved connection to Treg, because both agents keep a permission or key that Treg took back. Codex lists Treg's tools for this and starts no other server. A connection that Treg accepts is reused.
- Otherwise Connect asks Treg, even when Codex still holds a permission, because Codex doesn't tell what that one allows. The server stays off in Codex until the new permission has replaced it.
- Connect never replaces a saved key. It names the key as the cause and asks the member to disconnect Treg first.
- Connect refuses when Claude Code takes Treg from a project's approved settings. Those come before the profile and would sign in with their own permissions.
- A connection Workbench didn't limit is shown as one that may spend. No check calls a Treg tool.
- A cancelled connection removes its server entry and its permission again. A Codex entry that was there before stays, turned off. On macOS and Linux, Cancel and Disconnect keep Codex's permission, because the system's password store shares it between Codex profiles. A new connection there also replaces the shared permission with the limited one.

### Agent sessions

- **Tabs** — The console has one tab for each session, as many as the member opens. `Sessions` in `apps/desktop/src/application/sessions.ts` owns them. A tab is the member's own shell in a folder they chose, and at most one agent at a time works in it. The sites and their sign-in are the same for all tabs. The last five folders are offered for the next tab. Before the first one it is Workbench's own folder, `Workbench` in the member's home, which `bootstrap.ts` makes at start. A folder picked with Other folder… is saved first at once (`Preferences.chose`), because the system's folder window takes the focus and the list that asked closes; the list then opens again with it chosen.
- **Two ways to start an agent** — The list for a new tab opens a shell that starts the agent first. An agent of that list is checked before, and nothing opens when it is missing or signed out. Or the member types `claude` or `codex` in any tab, with any arguments. Both go the same way from there. When the agent ends, crashes included, the member is back at the prompt of that shell.
- **The shell** — `MemberShells` in `apps/desktop/src/infrastructure/shells.ts` finds the shells of the computer and starts one as any terminal does, with the member's profile and prompt. Its scripts in `apps/desktop/src/launcher/shells/` read the member's files first and then put Workbench's own `claude` and `codex` at the front of this shell's `PATH`, because a profile may put other folders there. Nothing outside the tab changes. PowerShell, Command Prompt, Git Bash, bash, zsh, fish, sh, dash and ksh are supported. Any other shell gets the `PATH` only from outside, so its own files can undo it.
- **Workbench's own commands** — They ask the window what to start and then start the real agent that the shell would have found, in the same terminal, folder and environment. On Linux and macOS `agent.sh` becomes the agent. On Windows `launcher.cs` waits beside it, because Electron has no console. The build compiles it with the C# compiler that every Windows has. A command that starts no session, such as `claude mcp list`, runs as typed. Without an answer the real agent starts as in any other terminal and says so.
- **The address of a tab** — `LocalTabDoors` in `infrastructure/session/tab-doors.ts` listens for a typed agent on a pipe or socket of each tab. The shell's variables name it. The address is no secret, because any program of the member can list the pipes of Windows, so the door answers only a caller that brings the tab's own random key in `WORKBENCH_TAB_KEY`, which only that tab's shell has. It answers with an agent's command, and only while no agent works in that tab. The agent and everything it starts no longer have these variables, so an agent's shell command can't ask the door of its own tab or another. A program that the member runs in a tab without an agent could ask there for an agent's place, just as it could start the agent itself. A program of the same member that reads the memory of the tab's shell could find the key, as it could find anything else of that member.
- **The end of an agent** — `processes` looks five times a second whether the agent still runs, because nothing tells a program about a process that it didn't start. Its tools, secrets and settings files go at that moment.
- **On screen and behind** — Only the session on screen moves what the member sees on the right. Another one keeps all product tools and works on. Its page tools answer that the member looks at another tab, and its changes wait among its own messages until the member chooses one. Its tab shows that it changed something, waits for an answer or ended. `SiteDebuggers` numbers the readings of all sessions together, so a handle of one never fits another.
- **What an agent does** — `ProgramStatus` in `apps/desktop/src/renderer/program-status.ts` implements the [Program Status Protocol](https://www.superlogical.com/rex/docs/build/program-status) (OSC 7501), in which a program tells its terminal that it works, waits or rests. Codex always says it. Claude Code asks first whether its terminal listens, and older versions than 2.1.295 never say it. What the installed versions do is in [Tried with both agents](#tried-with-both-agents).
- **What the main process knows of it** — `AgentWatch` in `apps/desktop/src/renderer/agent-watch.ts` tells it what a tab's agent does, the agent's own words about a failure, whether its line holds text (`input-line.ts`), and whether it waits for the network: Codex goes on trying without end then and says that it works, so its status row is read (`failure-words.ts`). Codex can also ask a question without stopping, and then says that it works while it sleeps: two rows above its line tell ("? 1 question"), and the tab counts as waiting (`asksOnScreen`). What stands in the line never leaves the window: only how many letters it has, which tells when words that Workbench typed stand there whole.
- **Who typed** — `Terminals.write` takes the member's own keys. `Terminals.hand` is for what a press on [the page of a project](#video-editing) types: one line, or the Escape that stops the agent. Nothing else uses it.
- **Closing** — Closing a tab ends its shell, its agent and nothing else. The window asks before that only when the agent works, waits for an answer or never said what it does. A shell that the member leaves without an error takes its tab along. Closing Workbench closes every tab.
- **Keys** — Ctrl+Shift+T opens the list for a new tab, Ctrl+Tab and Ctrl+Shift+Tab change the tab, and Ctrl+Shift+W closes it, as in Windows Terminal. On macOS the first and last are Command+T and Command+W. `onTabKey` in `infrastructure/tab-keys.ts` hears them before the window or a site does.
- **The member's profile** — An agent runs with its own profile as in any terminal: status line, theme, plugins, skills and renderer. A session adds two settings to Claude Code, the product servers it turns off and `DISABLE_AUTOUPDATER`. Settings that the member names with `--settings` join them in one file, because Claude Code takes only one.
- **Linux inside Windows** — A WSL tab is a plain terminal, and the list says so. Its agents are Linux programs that Workbench's commands and links can't reach.
- **What a session takes** — Measured on Windows on 21 December with the real agents at rest (`tests/native/tabs.spec.ts`): about 345 to 380 MB of private memory for Claude Code and 130 to 170 MB for Codex (once 250 MB), of which the four links take 41 to 42 MB, and 1 to 8% of one processor core. Four sessions took 1.0 to 1.1 GB above the 330 to 370 MB of Workbench without any. With the packaged program as the link, the day before, the same sessions took about 580 to 620 MB and 345 to 365 MB, the links 250 to 270 MB of that, and four sessions about 1.9 GB.
- `Terminals` in `apps/desktop/src/application/terminals.ts` owns every pseudoterminal, for the tabs and for sign-in. The window confirms what it has drawn, and a program that prints faster is paused.
- Closing a terminal ends what is attached to it. A program the agent detached keeps running, as after closing any terminal. Codex fetches its plugin list that way on Windows.
- Claude Code takes its own program away for some seconds while it updates itself. Ended just then, it leaves the member without the `claude` command. An agent in a tab therefore gets `DISABLE_AUTOUPDATER` in its settings, and `updateClaude` in `packages/agents/src/claude-code/update.ts` runs `claude update` as a program of its own that closing Workbench never ends. It runs once for each session, and only when `claude doctor` says that the member's updates are on. A version too old to say so isn't updated.
- `InstalledAgents` in `packages/agents/src/installed-agents.ts` knows about a running update. Every row that needs the agent, last30days and Treg included, waits for the program to come back and doesn't call it missing. A check that the update got in the way of runs once more. An update that an earlier start of Workbench left running isn't known.
- The same setting keeps Claude Code from updating its plugins during a session. An update that the member starts inside a session, such as the one Codex offers, still ends with the terminal.
- On Windows node-pty uses the console host it ships. The one in Windows stays behind after each session, and closing it starts a second copy of the packaged program.
- Codex starts with `--no-daemon`. Otherwise it leaves a server running after the session.
- In full screen the first Escape leaves it, also from the terminal. The next one reaches the agent.
- Claude Code asks to trust the home folder again on every start, and other folders once.
- The window keeps each terminal outside React, so its program keeps drawing while the member looks at another tab or screen.

#### Tried with both agents

Claude Code 2.1.358 and Codex 0.180.0 on Windows 11, on 27 and 28 December 2026. `tests/native/handing.spec.ts` belongs to every new version of either agent.

**With a scripted model**, each in a temporary home. The rows marked with Linux were tried in the container too. The spec repeats all of them, except where a row says otherwise.

| What | Claude Code | Codex |
| --- | --- | --- |
| **Words pasted into the tab, then Enter** (also Linux) | 10 of 10 arrive whole, with 76 and with 500 letters. The line shows them within 70 ms | 10 of 10. On Windows the paste reaches it as single keys, and 500 letters took up to 2.9 s to show, once in two pieces. Enter before all letters are shown becomes a new line, so Enter waits for all of them and 200 ms more |
| **Text in the line that nobody sent** (also Linux) | Told apart from an empty line and a grey suggestion. The first letter of the suggestion isn't dim, because the cursor stands on it. After `!` the line can't be read. Connected to an editor, Claude Code sometimes puts the file that is open there before the words, as `[⧉ In notes.md]`: that counts as nothing typed, also with brackets in the file's name (once by hand, the rest in `input-line.test.ts`) | The same |
| **One Escape** | Rests within 0.1 s while it thinks, in a tool call and at a question. Stopped before its first answer, it puts the words back into its line | Rests within 0.2 s while it thinks and in a tool call. At a question Escape is only a no, and it works on until a second one |
| **A failure told from an end** (the used-up plan in the spec, the rest by hand) | `state=error` with its message for a used-up plan, no credit, a failed service and no connection, the last two only after about three minutes of tries. A refused sign-in is `state=blocked:kind=auth` | `state=error` without a message, which stands only on its screen after `■`. Without a connection it says `working` for as long as it was watched, 200 s |
| **The program is killed** (by hand) | Its last state stays, and only the end of the terminal tells it | The same |
| **A tool that waits 90 s, called four times** (6 minutes by hand, one wait in the spec) | Says `working` all the time and goes on by itself. A single call of over two minutes goes to the background | Says `working` all the time and goes on by itself |
| **Pictures while nobody sees the page** (by hand) | `look_at_moments` gave the same ten pictures of a recording with a clock in it as in view: with another product in front, with another tab of the console in front, and with the window minimised | Not asked there. The page draws them, whichever agent asks |

**With a real model**, by hand, each in a home of its own that somebody had signed in to: Claude Code with Opus 5.6 at medium effort, Codex with GPT-6.3 Astra at low effort.

| What | Claude Code | Codex |
| --- | --- | --- |
| **Questions for permission in one first cut** | None in its auto mode. In the mode that accepts edits it asked for every single tool, its reading ones too: 18 times in a short one, each time with a yes for this tool from then on beside it | None, also when it is set to ask the person. It asks for Workbench's page tools, because of Workbench's own tools only those for videos are marked as reaching nothing further (`openWorldHint`) |
| **A zoom on each of the 20 buttons that a recording of half an hour points at** | All 20 whole in the picture, aimed by the pictures of `look_at_moments` alone | The same |
| **A first cut of a recording of half an hour**, from the press on the page until it was ready | 4.4 minutes, 38 calls, 93 pictures. Three runs the day before took 3.9 to 4.5 | 4.0 minutes, 35 calls, 47 pictures. Three runs the day before took 3.6 to 4.7 |
| **Stopped while it edits** (five times in all) | At rest within 0.9 s of the press, and no change after it | The same |
| **The member leaves the project** | Waits, and goes on by itself once the project is open again | The same. Told not to open the project itself, it did so by a click, so such a step is refused now |
| **Goes on with the work of the other one** | Yes | Yes |

- Whether an agent asks for permission is the member's own setting, and Workbench changes nothing about it. While one asks, the project says that it waits for an answer in its tab.
- Codex asks one question of its own in a new home: how its sandbox is set up.
- Codex reads the answers of tools with code of its own and prints a part of them. What it must know therefore stands at the beginning of an answer or a refusal.

### Session tools

Each agent in a tab has a tool server named `workbench` for the page on screen, the messages of its console and [the videos of this computer](#video-editing), and one beside it for each product with the product's own tools.

- **Link** — `SessionLinks` in `apps/desktop/src/infrastructure/session/` opens a private pipe or socket for each tool server of a session. The agent starts a link with `--session` for each. The link proves that it knows the server's secret, checks that the window knows it too, and then only passes bytes on. The same conversation protects the helper.
  - On Windows the link is `session-link.exe`, built from `apps/desktop/src/launcher/link.cs` with the C# compiler that every Windows has, as the launcher is. It takes about 10 MB instead of about 66 MB. It is built for 32 bits and without a console, so Windows starts no console host beside it and shows no window. It reads the window's two messages without a JSON library. It accepts the pipe's address with either slash, because Codex's settings turn every backslash around.
  - On Linux and macOS the link is still the packaged program (`session-relay.ts`). A shell script would need programs for the HMAC and the socket, such as `openssl` and `socat`, that not every computer has, and no compiler is on every one of them.
- **Secret** — Every tool server of every session gets a new one, which opens no other server, and none stands in an argument. Codex gets them as variables and passes each on by name. Its shell commands would get every variable, so `shell_environment_policy.set` empties these for them. Claude Code hands its own environment to every program it starts, so there each link reads its secret from a file, and the agent's settings name only that file.
- **An agent that starts itself again** — Claude Code does so with the same arguments after `/tui` and after its question about the fullscreen renderer. Its two settings files therefore stay as long as the session. `SecretFile` keeps the secret's file away while a link is connected and puts it back once none is, and a link that is faster waits for it. In that moment, while the member has a server turned off in `/mcp`, or after it ended the link by force, another program of the member could read the file. Codex 0.179.0 never starts itself again. It only asks the member to.
- **End** — The secrets and every connection end with the agent. Nothing that was still being read comes out. `Desk` in `apps/desktop/src/presentation/desk.ts` cuts the callers off itself, because the library behind it says goodbye to an agent that listens for changes and waits without end when that agent no longer reads.
- **Other product connections** — A session can't use the product servers in the member's own profile, so nothing acts as another account than the one on screen. Claude Code gets a deny list for this session. Codex gets each one switched off by name. The names stand in one value, because Codex splits the name of a setting at every dot. The servers of the project count too: Codex lists them itself, and for Claude Code `launch.ts` reads `.mcp.json` in the session's folder and every one above it. `product-bridge.ts` in `packages/agents/src/` also finds local programs that are told to reach a product, such as `npx mcp-remote`, by the address in their arguments and variables. The profile stays as it was. If its servers can't be read, the agent runs without Workbench's tools and with its own connections, and says so first.
- **Names of the product servers** — Each takes the name of the connection that the session turns off, a plugin's before any other. Claude Code then calls the tools `mcp__plugin_mentat_mentat__add_entry`, exactly as outside Workbench. The member's own permission rules and hooks for them, and the tools that the products' skills name, therefore keep working. Without such a connection the server is called after its product. Codex refuses a program in place of an address that stands in its own file. `connectCodex` tries that first, and the server is then called after its product or `workbench_<product>`. Rules in Codex's file for the old name don't reach it.
- **Product tools** — `ProductDesk` in `apps/desktop/src/presentation/product-desk.ts` passes the product's tools, instructions and resources on as they are: names, descriptions, marks and answers, and everything that the product offers the account. Workbench withholds none. The agent's own permission questions decide. The products' servers keep no session, so `ToolServer` in `packages/products/src/tool-server.ts` sends every request by itself, and a stream that ends without an answer fails at once.
- **How many** — The three products offer up to 431 tools together, 3 MB of text. Claude Code 2.1.352 and the current models of Codex 0.179.0 show their model only the names and look up the rest. With a model that Codex doesn't know, it sends all of them, about 920 KB, with every request.
- **The list of tools** — `ProductLine` in `infrastructure/access/` reads a product's list as soon as somebody signed in, and looks for changes once an hour at most. The list comes over a connection of its own, because it would hold up every other answer. `ProductLine` keeps the latest one in `tools/` on the disk, which holds descriptions and the account's id, and nothing that gives access. A session starts with that list, also while nobody is signed in. Claude Code reads the list again when it changed. Codex 0.179.0 doesn't, so there a product that nobody ever signed in to on this computer needs a new session after the first sign-in.
- **One account for one piece of work** — `ProductLine.visit` notes the account at the beginning. Every request of it asks for the token of that moment and isn't sent when that belongs to somebody else. The next call acts as the new account.
- **What the agent hears** — The first answer of another account says that the member switched, from whom and to whom. It stands in the text and as `workbenchNotice` in the structured answer, because both agents show their model the structured one alone. Without a sign-in every tool answers that nobody is signed in to the product, and works again right after the next one.
- **Page tools** — `PageTools` in `apps/desktop/src/application/page-tools.ts` works on the page that the member sees, after the product confirmed the member, and only for the session on screen. It checks the page again before an answer leaves. Its port, `PageDriver` in `page-driver.ts`, has one adapter, `SiteDebugger` in `infrastructure/views/debugger.ts`.
- **Naming a part of the page** — An agent names what it clicks, types into or marks by a handle from `read_page`, or without a reading by its name, its words or a record's `data-entity`, and `nth` when several fit. `page-finder.ts` finds it: controls first, then labelled parts such as headings and pictures, with the same name first, then any case, then a name that holds the words. Of several, the only one in view counts. A handle counts for the latest reading of the same address only. A site may keep its controls and change only the query, for example for the next record.
- **Steps** — `act` runs several of navigate, click, type, press, scroll, mark and unmark in one call, and ends with a reading when asked. It stops at the first step that fails, and says which one and what was done before it. Every single tool is one such step.
- **No fixed waits** — After a step the page has come to rest: it drew twice, and no request of its own page to another origin, its services, waits for an answer. A request counts for 3 seconds at most. Prefetched pages, pictures and the renewal of the sign-in aren't waited for. Something named that isn't there yet is looked for again while the page still waits, for 5 seconds at most. `read_page` waits the same way and says `loading` when it read a page that still waited. `RequestGuard` follows the requests with `onBeforeRequest`, `onCompleted` and `onErrorOccurred` of the product's session. Scrolling moves what scrolls at the middle of the window directly, because a wheel scrolls smoothly and its end can't be told.
- **Short answers** — An action answers the product, address and title, and only `current_view`, `scroll` and a reading add the size and scroll position.
- **What a page gives** — `page-script.ts` collects the visible text and controls in a JavaScript world that the site can't see. Covered and hidden text stays out, and so does what a scrolling area of the site cuts off. Fields for passwords, codes and cards have no name, value or handle, can't be typed into, marked or named, and no picture is taken while one is visible, also inside an embedded page. No key is pressed while the keyboard is in one. An embedded page of another site can't be checked, so there is no picture while one is visible. A date, time or colour field takes its value whole, in the form Chromium knows, and refuses another.
- **Limits** — One answer about a page holds at most 64 KB of text, 256 controls and a 4 MB picture. `act` takes at most 20 steps. `look_at_moments` answers up to 10 pictures of a video, each at most 1 MB.
- **Addresses** — `isOpenToAgents` in `packages/products/src/site-agent.ts` opens the content and public pages of the three sites. Sign-in pages and `/api` stay closed, because the session address there answers with the member's token. `navigate` asks before it opens a page. Every tool asks again about the page that is there, because a link or a redirect can lead elsewhere. Only HTML pages count.
- **The site's own navigation** — `RealmViews.visit` asks the site to go to another of its content pages without loading a document, as its own links do. Where the page sets `data-kyiaku-navigation="1"` on `<html>`, the three sites publish the navigation contract (version 1, owner's decision R): `askSite` in `site-navigation.ts` sends `kyiaku:navigate` with the absolute address, and after a product tool changed the product `kyiaku:refresh`, from a world of Workbench's own (`navigation-script.ts`), and waits for the site's `kyiaku:navigated` or `kyiaku:refreshed` with the same id. Every `detail` is a JSON string both ways, because objects don't cross between the page's world and Workbench's, and an answer that doesn't parse or has another id counts for nothing. The page on screen is shown as ready once the site answered ok, so a page of the contract also shows a tool's change without a new document. A page that sends the site on to another path, such as Fuseki's backlog, never answers for the address asked for, so Workbench stops waiting as soon as the site moved elsewhere. A site without the attribute, or one that refused or didn't answer within 10.5 seconds, gets the router fallback: `moveWithin` hands the path to the Next.js router in the page's own world, after the question a browser asks before it leaves, which a page with unsaved changes answers by staying. Then, and when the site has no router, the page loads as before. It also loads when the address is the one on screen and nothing changed, when the router took longer than 10 seconds, when a refresh was refused or unanswered (a page that the site doesn't refresh yet answers "unsupported-page"), when a product tool changed the product and the site has no contract (the router brings no new data), and always after another account signed in, so nothing of the other account's page stays. Fuseki opens an item with its own navigation in a dialog over the page before it, as a member's click does.
- **Marks** — `mark` highlights, underlines or outlines a part of the page for the member, and brings it into view. `SiteOverlays` in `infrastructure/views/overlay.ts` keeps the marks of every session and draws them with `mark-script.ts`, in the same layer as the outline of a record. A mark remembers how it was named, so it finds its element again when the site draws its page anew, and it follows scrolling, sizes and the layout every frame. It is drawn only on the path it was made on. A page that an agent loads keeps the marks of the same path, and the member's own reload takes them away. `unmark` takes one mark of the session away, or all. They all go when the session ends. A mark that something of the site covers is answered as covered.
- **Unsaved changes** — A page that refuses to be left stays open, and `navigate`, `click` and `act` say why. Nobody's input is thrown away.
- **What only the member may do on a site** — An agent's clicks and typing may make every change and delete that the signed-in account can make on the site. A few areas stay the member's, named by their service addresses in `member-only.ts` and each product descriptor's `memberOnly`: payments and billing, inviting or removing people and changing roles, the platform's administration, Mentat's scanner included, and signing in, out or switching the account. In Benevox also how the agents work (its page **Method** and using or turning down a suggested text), the yes to a font, and what a look keeps: keeping, choosing and removing. A request there is stopped, and the agent reads one sentence: "Only the member can change payments and billing, so Workbench stopped this request of the site." Publishing is an agent's to do since the owner's decision of 21 December: Kyiaku's articles, Benevox's "Approve for publishing" and "Move to Analysis". The service addresses are compared in every spelling the services take. `tests/fixtures/site-requests.json` lists every writing request of the three sites, and its test fails when a request with a telling word such as `billing` or `invitations` passes, or when one of the descriptor's addresses no longer exists.
- **Requests of a site** — The site can't tell the agent from the member. `RequestGuard` stops what only the member may do while the agent was the last to use the page, and for two seconds after it. A page that the agent opened counts as used by it. A page that signs the member in doesn't, because agents can't use it.
- **The member's own changes** — They pass, with one exception. A change of the member's areas that comes within two seconds of an agent's action is stopped even after the member pressed something, because it may still be the agent's. The website pane then says so and asks the member to make the change again. The message goes when the member closes it, makes a change that goes through or goes on to another page. A press while the agent's own click, typing or scrolling is still under way counts as the agent's, so a change it causes is stopped without this message.
- **Deletes** — A delete goes to the product at once, by tool or by the site's own button. The products mark their deleting tools with `destructiveHint`, and `click` and `act` carry it too. Agents may go by it when they decide whether to ask the member. Claude Code 2.1.352 asks in its manual mode. In its auto mode, the default of that version, its model judges each call instead. Codex 0.179.0 asks before every tool that isn't marked as reading, as long as its approval policy lets it ask. Mentat refuses a delete for an older canvas version than its own. Fuseki compares none, and a person can restore a deleted item there. A deleted record isn't listed in the console, because nothing is left to show.
- **Several products at once** — `Compare` in `apps/desktop/src/application/compare.ts` puts the product and project on every answer of `list_sources` and `compare`. `compare` uses only tools that keep to one project, because any other answer could belong to another one. `ignoresProject` in each product's `reads.ts` names the tools that take a project and then go by another id, such as Mentat's `get_history`. In Benevox a channel counts as a project. "Access denied" means that the product said so. A product without a sign-in is `signedOut`. Fuseki doesn't tell a hidden project from a missing one, so Workbench calls both missing.
- **Finding a project** — `list_sources` gives at most 50 active projects of each product and takes a search, because an answer with thousands is too long for an agent to read. It counts what it left out: more matches, and closed projects, which are archived or, in Mentat, killed. `compare` still reads a closed project that a request names.
- **Lost answers** — When the answer to a change gets lost, the agent hears that nobody knows whether it arrived. Workbench never sends it again.

A server in the member's profile whose own script holds the product's address can't be recognised, so it stays on. A program that the agent starts itself can still ask the agent's memory or use a token it finds elsewhere. Workbench can't prevent that, and the products can't recognise it.

### Showing saved changes

After an agent changed a record, its page opens beside the terminal, the record is outlined, and one line joins it to its title in the console. An edit of a video stands in the console too, and opens only by a press.

- **Receipts** — `LineTools` reads the product's own answer to a change with `saved` in each product's `focus.ts`, and never the terminal's text. Each receipt of the latest agent of a tab is a message of its own in the console, see [Console messages](#console-messages), at most 100. It lists no reads, unlike the Focus mock. The mock's Website options menu isn't built either: its one entry leads to a saved Benevox video. Of Benevox only the edits of its video editor have receipts, whatever tool made them: their answer names the film's version, what was changed and its address.
- **Quiet receipts** — An edit's receipt has `isQuiet`. The open project shows the change by itself, and a founder who left the project isn't taken back to it, so `RevealChange` lists it and opens it only by a press. A call with several edits is one receipt, such as "12 changes", that leads to the project. Quiet receipts don't count in the measures of changes that were seen in place.
- **Addresses** — `recordPage` in `packages/products/src/focus.ts` accepts only the exact own page of a Mentat canvas entry, a Fuseki work item, a Benevox video or a project of its video editor, and rebuilds it from its ids. A project's address may name one thing inside it: `?element={id}` for something that was added to the video, or `?part={recording}:{ms}` for the part that plays that moment. The `data-entity` is then that thing's, and the product is asked about the project. Anything else is called untrusted and never opens.
- **The mark** — Each product puts `data-entity` with the id from the address on the record. The wiki of each product describes it as a contract. Workbench looks at nothing else on a page, apart from the `data-kyiaku-navigation` attribute of [the navigation contract](#session-tools). Elements under `aria-hidden="true"` don't count, because a list stays behind an open dialog.
- **A site that moves by itself** — A site can write the address of a page once more just after it loaded, Fuseki loads its page anew a moment after it fetched its data again, and an overtaken document can still arrive after the newer one was asked for. None of the three means that the member went elsewhere. `realm-view.ts` therefore ignores the repeated address, loads the page it asked for instead of the one that reloads, and doesn't count the overtaken document.
- **Finding a record** — `RevealChange` in `apps/desktop/src/application/reveal-change.ts` opens the record's own address, with the site's own navigation where it can. Lists may filter, page or leave out the row, and no list address shows every record for sure, so there is no "Show in list" command. A record that the member sees outlined already keeps its page, unless a product tool may have changed the product since it was loaded. Then a site of the navigation contract fetches its data again, and any other one loads the page. A project of the video editor and what is in its video are only seen on the project's page (`isSeenOnItsPageOnly`), so a press on one goes to its place there from a list, and from another place of the video.
- **What the product says** — `ProductRecords` asks the product for the record as the member who is signed in to its site, while its page opens. 403 is "Access denied", and missing is the product's own sentence. Both end the wait for the mark at once, and the site explains it on its page. A record whose page outlined it before the answer stays shown, and its title comes with the answer. An address that leaves out the project is asked about first, and then a denied record's page stays closed. Fuseki and Benevox don't tell missing and hidden apart, so Workbench says missing. A Mentat address without its project is looked up in the project that the member chose last, as the site does. Once the product has a record, `RevealChange` keeps the full address of it for the rest of the session. Every result of that record opens there, whatever project was chosen since and however somebody names the record next.
- **Nothing to outline** — Two matches that stay for a second are "No unique match". A page without a mark for 15 seconds says that the record can't be marked. If the product couldn't be asked before, Workbench asks again first, and says so when it still gets no answer. A later single match is still outlined. If the tab leaves the record's own page before the record was found, the receipt says that another page was opened in its place.
- **Drawing** — `SiteOverlays` runs `mark-script.ts` in a JavaScript world that the site can't see. It draws the outline and the website's half of the line above the page, takes no clicks and changes no element of the site. The outline stops where a menu, notice or fixed bar of the site covers the record, and the line ends where the record can be seen. The window draws the other half up to the divider in `connector.ts`. At a display scale such as 125% both halves and the outline fill whole pixels of the screen, because a line over parts of pixels looks pale. Each side tells the other when its end is out of view, and then neither half is drawn. The record that was opened last stays in view of the messages when sizes or messages change, together with the reason when it can't be seen, unless the member scrolled it away. Only the next opening or the next message scrolls them again. The console's half starts beyond the right edge of the record's row, at the height of its title. `RevealChange` counts the openings, because one that fails at once is over before the window drew it.
- **Order** — Changes of the session on screen open one after another, in turn with its page tools. A record that the member chooses comes first, and changes saved before that choice stay in the list without opening.
- **Failures** — A page with unsaved changes stays, and the receipt says so. Workbench never repeats a change to fix its display.

### Console messages

An agent can put three kinds of message into the console of its tab: a list of records, a change it made, and a question whose buttons answer it. The window draws them as cards, see [DESIGN.md](../../../DESIGN.md#console-messages).

- **Where they stand** — In a strip at the foot of the terminal, directly under the agent's input and above the status strip, in the order they came. The owner accepted the strip on 21 December, with the newest message whole and every older one folded to one line. They don't stand between the lines of the agent's own output, because neither agent leaves room there that Workbench could rely on. Small trials with Claude Code 2.1.352 and Codex 0.179.0 in xterm's own buffer, in both renderers of each, found: Claude Code shows a tool's answer only as "Called workbench (ctrl+o to expand)", in the classic and the full-screen renderer, so lines that a tool's answer reserves never reach the screen. Codex shows the first three lines of an answer inline and none in its full screen, which is its default. The full-screen renderers of both draw on the alternate screen and scroll their transcript themselves, so a decoration on a line of the terminal would stay where it was while the text moved under it. Codex inline and Claude Code in full screen clear the screen and the scroll-back when the terminal changes size and draw everything again, which removes every marker. Writing lines of Workbench's own into the agent's output would break the cursor positions that both agents count on. The strip covers nothing, and the terminal keeps all its text.
- **Lists** — `show_list` takes a title, a short summary and up to 25 rows, each with the own address of a Mentat canvas entry, Fuseki work item, Benevox video or project of its video editor, a title, a code and a state. `RevealChange` checks every address with `recordPage`, and lists nothing when one row isn't a record's own page. Each row is a record like a receipt, with `list` naming its list, so a press opens its page, outlines it and draws the line from that row, and what the product says about it stands below it. The product's own title replaces the agent's once the product answered. A Fuseki item gets its code by itself, because members call it by the id in its address. A Mentat entry's address holds only an id, so it gets the reference code, such as CH.NOTES-36, that Mentat answers for a change or for the record, with `codeOf` in its `focus.ts`.
- **Changes** — A saved change stands as a message by itself, as before, and opens its record without a press. An edit of a video waits for the press.
- **Questions** — `ask` takes a question and two to four answers. `Questions` in `apps/desktop/src/application/questions.ts` keeps it open until the member presses one, the agent takes its call back, or 25 minutes have passed, and answers the text of that button. Claude Code ends a call to a local tool server that stays silent for 30 minutes. Codex ends one after a minute by default, so `connectCodex` gives the Workbench server `tool_timeout_sec` of 26 minutes. A question that no longer waits keeps its buttons, disabled. While one waits, the tab shows that its agent needs an answer.
- **Order** — `RevealChange` and `Questions` take a place for each message from one counter in `bootstrap.ts`, and the window sorts by it.
- **Data only** — Every text is checked by `messageInputSchema` in `packages/contracts/src/console-messages.ts` for its length, and refused with control characters or signs that turn the direction of text. The window sets it as text, never as HTML, and links only to the records of the three sites, which open in their tabs. A tab keeps its latest 40 lists and 40 questions. They go with the agent, like its receipts.
- **Folding** — The newest message is whole. Every older one is one line: a list its title and the number of its records, a change its code, title and verb, a question that no longer waits the question and its answer. A press or Enter opens it, and its first line folds it again, until the next message comes. A question that waits and the message whose record is outlined or opening stay whole, so the line always has its row. `Messages` in `apps/desktop/src/renderer/messages.tsx` keeps this in the window alone.
- **Keyboard and screen readers** — The strip is a list that announces new messages. A folded line is a button with `aria-expanded`, named by what it says, such as "Fuseki · Workbench, 2 records" or "Who should approve the menu? Answered Ramona". The keyboard stays on a message that the member opened or folded. F6 moves the keyboard from the terminal to the open question, or to the last button, and back, and Escape goes back too. A press on an answer gives the keyboard back to the terminal.

### Video editing

- [The video editor](../subsystems/video-editor/architecture.md) spans the desktop, contracts, video engine and packaging. Its systems cover [scene files and inspection](../subsystems/video-editor/systems/scenes.md), [sound and exports](../subsystems/video-editor/systems/sound-and-exports.md) and [cutting a person out](../subsystems/video-editor/systems/person-cutting.md).
- **Scenes** — [A private origin for each opening](../subsystems/video-editor/decisions/ADR-001-scenes-have-a-private-origin.md) separates the scene from the product and from other scenes. `ClosedSessions` reuses in-memory sessions. `SceneScreens` serves the explicit file map. The page gets a port and the missing names. The page that opened the window can read the project paths it requested with `scenes.asked` and inspect a slow script with `scenes.where`.
- **The project folder** — `put_scene_files` belongs to the project and run of the tab that calls it. `SceneFolder` counts UTF-8 bytes over each page's dependencies, sends missing texts four at a time through `MemberScenes` and commits one change. `SceneCodeStore` checks SHA-256 and keeps texts for 90 days since last use, scoped to the project and member. Other files stay here. `MadeFiles` copies them under `video/made` by fingerprint, with project references in `scene-files.json`. Undo can still need them. Only deleting the last project removes the copy. A voice can be transcribed directly, with `startMs` for the cut and `saidMs` for the audible beginning.

A founder edits recordings or starts a motion video with a clock and local files. Benevox's page draws, plays and cuts, and Benevox keeps the projects. Workbench keeps the files, writes down what is said, finds where a camera's file belongs, cleans a voice, makes the finished file and keeps its parts, so that the next one makes only what changed. It also hands the member's requests to the agents in its tabs. No picture and no sound leaves the computer. The editor's screens and its method belong to Benevox and aren't described here. Why it is split this way: [ADR-002](decisions/ADR-002-benevox-pages-reach-this-computer-through-one-checked-link.md) and [ADR-003](decisions/ADR-003-the-page-draws-a-film-and-an-engine-beside-workbench-makes-the-file.md). Why a request goes in as a typed line: [ADR-004](decisions/ADR-004-a-request-of-a-page-goes-into-an-agents-tab-by-the-members-press-alone.md).

| Word | Means |
| --- | --- |
| Link | `window.kyiakuEditor` on Benevox's own pages: a version, questions with answers, and events |
| Ability | What this Workbench can do for the page: `tools`, `update`, `recordings`, `words`, `exports`, `files`, `camera`, `voice`, `mix`, `moments`, `parts`, `agents`, `programs`, `looks`, `scenes`. `hello` names those that are there |
| Video tools | ffmpeg, ffprobe, whisper-cli, the speech model, the voice detection and a sample. A download of its own, about 400 MB |
| Engine | The program in `packages/video-engine` that starts the video tools, in a process beside the window |
| Copy | A recording in parts of 4 seconds that every page can read, for one that the page can't read well |
| Stretch | A piece of an export's picture that the page draws in one go, from a whole picture on |
| Whole picture | One that needs no other to be decoded (IDR). A stretch and a copied run can begin only with one |
| Key | SHA-256 of everything that decides how a stretch looks, or how a part of the sound is heard. The page makes that of a stretch, Workbench that of a sound. It never says where in the film the part stands |
| Finished part | A file that is kept by its key: the H.264 of one stretch, or the AAC of 60.8 seconds of sound |
| Copied run | Pictures that a film takes out of a recording as they lie there, without encoding them again |
| Strength | How strongly a voice is cleaned: `Light`, `Medium` or `Strong` |
| Work | What one agent does on one project, or on one look, between its start and its end. Benevox calls it a run |
| Look | How an organisation's videos look, kept at Benevox: colours, fonts, logos and more. Workbench knows only its files and its id |
| Program | HTML that an agent wrote for a look. It runs in a window that nobody sees |
| Scene | A page with a project-relative path, files, a clock and a private renderer. A motion video can use a clock without a recording |
| Prepared sound | Local audio made at the requested speed and pitch, with a cache key shared by measuring, playing and making the file |
| First cut | The first version of a video, which a founder asks an agent for. How it is made belongs to Benevox |
| Line of loudness | How loud a sound is at different times in the film. An optional bend changes the path between points. The active lines multiply |

**Where it runs** — The link, the download, the engine, writing words down, cleaning voices, exporting and making ahead need the window and end with it. Nothing of them runs in the helper or in a start without a window. `openEditor` in `apps/desktop/src/composition/editor.ts` puts them together, and `openWindow` calls it. What each ability of the link answers stands in `editor-answers.ts` beside it.

**The link**

- **Who gets it** — `RealmViews` gives a preload only to the view of the product whose descriptor has `videos`. That preload, `apps/desktop/src/preload/editor.ts`, shows the frozen object only to pages of the product's own origin. A frame in the page, the product's sign-in, another product and a browser get nothing. It passes text on and decides nothing.
- **Who is answered** — `EditorLinkDesk` in `apps/desktop/src/presentation/editor-link.ts` answers the main frame of that origin alone, and only while the product confirms the member. A `hello` waits up to 15 seconds for that. Questions and answers are JSON of at most 8 million characters. They and the events are checked with Zod.
- **The contract** — Version 1 stands in `packages/contracts/src/editor.ts` with separate schemas for files, values, scenes, inspection, sound, exports and person tools, and the names without Zod in `editor-wire.ts` beside it. Benevox keeps schemas of its own, and both repositories check the same bytes of `tests/fixtures/editor-link-v1.json` with its SHA-256. What one side doesn't know is left out, and an unknown question is answered `Unsupported`. A new question comes with an ability. `mix` answers `sounds.make` and `sounds.measure`. Pages that declare `scenes` support also receive the new window, person, ahead and export events. `parts` holds what goes by keys: `exports.estimate`, `ahead.begin`, `ahead.stop`, `projects.copied` and `projects.deleted`. The version rises only when an older page could no longer use a newer Workbench.
- **Paths** — The page gets ids, names and facts of files, never a path. A dropped file's path is read in the preload and goes to the main process alone. The page learns a chosen folder's name, not its place. Of a question that fails it hears only that it failed, because the error may name a folder: the log has the cause. It never hears either what the finished parts take: `pageToolsSchema` leaves that out, and only Workbench's own Settings get it.
- **Files** — The page reads them at `kyiaku-media://<key>/`, which `MediaAddress` in `infrastructure/editor/media-address.ts` answers: `recording` for a file of any kind, `still`, `copy`, `voice` for a cleaned one, `levels` and `loudness` for what was measured of a sound, also of a cleaned one, the picture of a `project`, `pictures` for the index of a recording's pictures, or 204 when none can be copied, `stretch` for the encoded pieces of an export or of an offer, each with the byte at which it begins (`?at=`), `pasted`, which takes a picture of up to 50 MB that is nowhere on the disk, `look-file`, which takes a file of a look, and `look`, which takes the pictures that an agent asked for. A copy or a voice that is still being made is answered with 503 after 20 seconds, and the page asks again. Every page gets a key of its own that ends with it. Electron names who asks (`initiatorOrigin`), and whoever may not ask gets 404 for everything. The handler answers a range with 206 itself. Finished parts have no address: nobody but Workbench reads them.
- **Scene and sound bytes** — The same checked media address gives the page prepared audio, bands, beats and playable finished parts. Picture requests carry an opaque id. Only Workbench knows any local source or destination path.
- **A request to an agent** — The ability `agents`. `AgentTabs` in `apps/desktop/src/application/editor/agent-tabs.ts` answers which agents are open in the tabs, which of them is free and which one a request goes to, for a project or for the page of the organisation's looks (`about` in the contract; the latter comes with the ability `looks`): the one that worked there last or that the member chose since, or the only one. `agents.choose` keeps such a choice while Workbench runs, `agents.start` opens a tab with Claude Code or Codex, and the event `agents` says that something of the list is different. `agents.send` types one line of at most 900 letters into that tab, waits until all of it stands there and presses Enter. It refuses an agent that works, asks something, or whose line holds the member's own text. `requestWordsSchema` lets no line break, control character, change of direction or command of the agent through. `agents.send`, `agents.start` and `agents.stop` are answered only while the member has just pressed something on the page. The preload asks the browser itself whether something was pressed. An agent's own click there looks the same to the browser, so `EditorLinkDesk` also asks the view's `RequestGuard` who used the page last, and refuses while that was an agent. `comments.written` tells Workbench of a new comment once the product has it. It needs no press and asks for nothing: `EditorComments` beside `AgentTabs` hands it to whoever listens, and nobody does yet.
- **An agent's work** — `AgentWork` beside it learns from the product's answers to an agent (`LineTools`) which tab works on which project or look. Nothing is made ahead meanwhile, and while one works on a look, Benevox's pages are kept awake. `agents.stop` types Escape once into that tab, once more only when the agent goes on after a question, and takes away words of the page that the agent gives back into its line. From then on `LineTools` refuses every call that names the run, until it goes on, and every `start_run` that isn't on a channel from that tab, until its agent has come to rest: what it does after that is the member's word. Of every work `MemberWork` tells the product as the member: once a minute that the agent is alive, at once when it waits for an answer in its tab or for the project to be opened, and why it ended too early: its tab was closed, its program ended, it failed with a message (`agent-failure.ts`), it rested for 20 seconds with its work not ended, it waited for the network for 35 seconds, or the project stayed closed for 20 minutes. Of a look it tells the same at the look's address (`packages/products/src/benevox/looks.ts`). Which page an agent has to see says a `WantedPage` (`page-open.ts`): a project's own, or any page that a signed-in member works on. What isn't heard is told again after 5 seconds and after a minute; the product ends a silent work by itself.
- **Files of looks** — The ability `looks`. An organisation's logos, graphics and sounds are kept at Benevox, and a project on another computer needs them here. The page streams one to `look-file` with its name, its fingerprint and its size. `LocalFiles.takeFromLook` answers a file at once that is here already. Else `LookFiles` in `infrastructure/editor/look-files.ts` says before the first byte what the disk lacks, writes it beside its place, and gives it its name only when size and fingerprint are right. From then on it is a file like the others, also without internet. It isn't offered as used before until the page says that it was used. One that was changed or emptied is only missing, so it comes again and keeps its id.
- **Programs** — The ability `programs`. Things of a look may be code that an agent wrote, and a page can't draw that while nobody sees it. `programs.open` opens a window that is never shown (`ProgramWindows` in `infrastructure/editor/closed-window.ts`), with a document of the page's, and hands its port to the page as the ports of stretches come. The program itself comes over that port. Each window is a sandboxed process of its own, drawn off screen, with browser storage in memory. Every request but its own document, `data:` and `blob:` is cancelled, its proxy leads nowhere and holds for this computer's own addresses too, and it can neither leave its document nor open, save or be allowed anything. `ProgramPages` lets a page have eight, closes them with the page, also when that crashes, and tells it with `programs.ended` of one that crashed or took over 2 GB. Closing ends the process, so code that never ends holds up nothing. They get the preload of the editor's pages, which in them only hands on the port. **Raise Electron after each security release of Chromium**: these windows run code that nobody here has read. Why they are windows: [ADR-003](decisions/ADR-003-the-page-draws-a-film-and-an-engine-beside-workbench-makes-the-file.md#added-on-28-december-2026-with-ben-24).
- **Update** — A page that needs a newer Workbench asks `workbench.update`. `WorkbenchUpdate` looks for it and starts it as soon as it is ready. The window asks first when the restart ends something.

**The video tools**

- **What they are** — `packaging/video-tools/sources.ts` names every address with its SHA-256, and `version.json` the version. `pnpm video-tools` puts them together for the computer it runs on, asks ffmpeg for every encoder, decoder and filter of `NEEDED_OF_FFMPEG` in `build.ts`, and has the finished tools write down the sample. It stops unless they find the two long pauses and three ums that the sample has. `parts.json` inside says where each part is, so no code holds the name of a model. `SOURCES.txt` names every file with its version, address and licence, and the build stops at a file that no part in `sources.ts` holds. On Windows arm64 whisper-cli takes LLVM's own OpenMP runtime under the name `libomp140.aarch64.dll`, because Microsoft's may not be passed on.
- **How they are trusted** — The list of the download, `video-tools.json`, stands inside the program and is signed with the channel's key. What is signed starts with the kind `video-tools`, so neither this signature nor that of a release passes as the other. Its size is known without a connection, and a Workbench gets only the tools that it knows.
- **Download** — Nothing is fetched before the member presses **Install**, on the page or in Settings. `SignedDownload` checks the room, the digest and only then unpacks, as for [updates](#updates). `SignedVideoToolsFolder` keeps one folder for each version, which has its name only once it is whole. A download that stops or fails leaves nothing. An older version stays until the newer one is there, and while an export runs.
- **In Settings** — The row "Video editing" shows only to a confirmed member of Benevox, once the tools are there or a page asked for them (`VideoToolsRow`). Under it stands "Finished parts of your videos" with what they take and **Clear**, once the tools are there or parts are kept. Both are refused while an export runs or waits. **Remove** takes the finished parts too. Projects, recordings and finished videos stay.
- **Person tools** — A separate signed list offers clip tools and a second model for photographs. `PersonTools` installs them only after a founder's press. Settings can remove these tools while keeping original files and completed cut-outs.
- **Without them** — A build without the video tools offer still answers `agents`, `programs`, `scenes` and, if configured, `update`. Operations that require a missing download report its state or unavailability.

**The engine**

- `EngineProcess` starts `dist/engine/engine.js` as an Electron `utilityProcess` with the first job, so a heavy file or a crash holds up no window. One that ended unexpectedly fails its jobs, and the next job starts a new one. Its programs end with it.
- `packages/video-engine/src/jobs.ts:ENGINE_JOBS` defines the jobs and the checked messages in either direction. They cover reading and transcribing media, preparing sound, inspecting pictures, measuring loudness, cutting people out, making parts, joining them and checking the result. Progress and cancellation belong to each job. A full disk has a distinct answer.
- Every program opens a video or a sound of the founder with `opened`, which allows files only and the readers of its kind: for a recording those of MP4 and MOV and of MKV and WebM, for a sound those of MP3, WAV, M4A, OGG and FLAC. A playlist that calls itself a video or a song can't name another file or address. A place in a file is looked up by the file's own time (`seekTo`), because not every recording begins at 0. A picture is given to ffmpeg as bytes, because ffmpeg takes a `%d` or a bracket in its name for a row of pictures, and is read strictly, or one that stops in the middle would pass.
- `SoundWorkers` mixes several parts of a film's sound at once, each in a thread with an ffmpeg of its own: half as many as the computer has logical processors, six at most. A thread is `engine.js` started once more, and the threads end when nobody waits for a part.
- `readingOf` in `sound-reading.ts` says how a sound is read, for the mix and for how loud it is: one channel is heard on both sides, and many speakers become two. `atItsTime` puts silence where a file has no sound, so the place of a value is its time in the file.

**Files**

- `LocalFiles` keeps the files that the founder picked or dropped. A file is known by its fingerprint: SHA-256 of its size and of 16 blocks spread over it. So one that was moved is found again, and another one under the same name isn't taken for it. Only a picture follows its place (`followsItsPlace`): when another one lies there now, `recordings.here` answers it as `became`, a file with an id of its own, and the page puts it where the old one was. A clip or a song stays missing, because the cuts may not fit its length. The event `files` comes also whenever the window gets the focus, because a file may have been changed in another program. A recording is only read. `FILE_KINDS` in `file-kinds.ts` lists the kinds, each with its endings and its reader: recordings (including cameras and clips), pictures, sounds, fonts, models, libraries and data. `KINDS_FOR` says which of them each use takes.
- `LineUps` finds where a camera's file stands beside a recording. The engine reads the camera's first sound at 8 kHz, and the recording's sounds one after the other, the spoken one first, until one is in both. `line-up.ts` finds the place roughly by how the loudness goes up and down, and then by the sound itself. The answer is how much later the camera started and how much faster its clock runs, or that the two share no sound. It needs about 20 seconds that both files heard. A page that goes away stops it. Nothing of it is kept here.
- `RecordingCache` keeps what was worked out from a file: loudness, small pictures, words, copies, cleaned voices, prepared audio, bands, beats, the index of its pictures, and a FLAC in Matroska of a song that no page can decode, such as Apple's lossless kind (`readable`). The longest unused goes first above 20 GB, except what this Workbench used since it started. The finished parts, below, have a limit of their own.
- `Copies` makes parts from the watched place on, one run at a time. `Play` is for watching, at most 1080 rows. `Full` is for the export, and for what is made ahead of one. `Hdr` uses 10-bit AV1 in Matroska with PQ and Rec. 2020. Standard-colour copies of HDR recordings use `HDR_TO_NORMAL`. A copy is made only while somebody needs it: `copies.stop`, a page that goes, or the end of the last export stops it, and its parts stay. While words are written down only the minute after the watched place is made. A copy made in advance also runs below the other programs (`givesWay` in `packages/programs/src/process.ts`), because at the same priority it made listening more than ten times slower. One that the page waits for, because it can show nothing else, as with HDR, does not. A part that found no room on the disk is answered with 507, and the page then says that the disk is full.

**Words**

- `Transcriptions` writes down one sound of one recording after the other, in parts of about a minute and then five. Each part is kept before the page hears of it, so writing goes on after a restart where it stopped.
- `WhisperListener` starts whisper-cli on the processor, never on the graphics chip, with half of the logical processors. It corrects two things in the word times: whisper.cpp gives the moment at which a piece of text ends, and leaves out the silence that the voice detection took away.
- `atQuietPoints` finds where each word begins and ends, because the program knows it only roughly. It chooses all edges of a part together from the loudness: near the heard times, every silence between two words rather than in one, and each word about as long as its letters let expect. The time of a comma or full stop may hold the beginning of the next word. An edge lies at most 120 ms from where it was heard, or at a silence that comes within 300 ms of it. Then each one moves to the quietest 10 ms beside it: within 20 ms where two words touch, which then share the point, and within 120 ms in a silence. Words never overlap, and the same recording gives the same times.
- `pausesOf` finds the pauses from the loudness.

**Clean voices**

- `VoiceCleaning` cleans one voice after the other, each a sound of a recording in one strength, and tells the page which share is done. The cleaning runs below every other program. The page can take its wish back with `voice.stop`, but a voice that an export needs goes on. Nothing is remembered of one that the end of Workbench broke off: the page asks again.
- `cleanVoice` in `packages/video-engine/src/clean-voice.ts` does it with ffmpeg's own filters. `arnndn` takes the noise away with RNNoise's model, which is part of the program (`voice-model.ts`), so the video tools needn't be downloaded again for it. A gate, `agate`, holds the pauses down, `deesser` softens sharp sounds, and `dynaudnorm` brings quiet and loud sentences together. The gate goes by the quiet tenth of the recording's own loudness. `STRENGTHS` says how much of each a strength gets. Why these: [ADR-003](decisions/ADR-003-the-page-draws-a-film-and-an-engine-beside-workbench-makes-the-file.md).
- The result is a FLAC in Matroska in the recording's cache, in which a page can begin anywhere. The delay of the model is taken out, so every moment stays where it was. Its loudness is measured at once.
- The file's name holds the sound, the strength and `CLEANING_RULE` of `recording-cache.ts`. The key of a part of the sound holds the same name. Whoever changes how a cleaned voice sounds raises that number, or the voices and the sounds that were kept stay as they are.

**Exports**

- **Kinds and selections** — The [export system](../subsystems/video-editor/systems/sound-and-exports.md) chooses the writer and check for the order. The regular MP4 route below can reuse H.264. Other orders use full-colour H.264, AV1 with HDR, ProRes or VP9 with alpha, GIF or numbered PNGs. A selected range keeps the film's original sound order with `soundFromMs`. Rows can supply values and local pictures for successive files. `exports.goOn` asks the current page for an updated order for a stopped export.

- **The line** — `Exports` makes one after another. The page orders the stretches with their keys, the sounds, how loud the film gets, the subtitle lines, and names every file that is shown or heard. When one isn't where it was, the export doesn't begin and the page hears its name. `ExportMaking` makes one, with its room and a second try, and `ExportRun` one file. While no page of Benevox is open, or nobody is signed in, an export waits.
- **What is made** — `planOf` decides for each stretch by itself: it is copied out of a recording, it is here from before, or the page draws it. The page is asked for all that is missing in one list (event `stretches`), and the same pictures twice in a film are drawn once. A newer list takes the place of the last one.
- **Drawing** — `DrawnStretches` takes in what the page encodes as H.264 on the video chip, and asks again after a reload or after the computer slept. From the first stretch on that the page can't encode, or that a film can't take, whole pictures go through a port to the engine and are encoded with x264. A film may hold both. `StretchFile` in the engine refuses a stretch with another number of pictures, one that doesn't begin with a whole picture, one whose brightness goes from 0 to 255, and one whose pictures wait for later ones.
- **Copied runs** — `writePictureIndex` looks through a recording once and writes down of each picture when it is shown, how large it is, and whether a run can begin or end with it. The page reads that index and says which stretches a recording has as they should be; Workbench takes them from there. That needs H.264 of a profile that every chip decodes, 8 bit, upright, in the colours of BT.709, with the same settings from beginning to end. Every other recording is drawn, and nobody hears of it. `CopiedRecordings` leaves out a recording that once made a file wrong, and of more than 14 with different encoder settings those with the fewest pictures. `PICTURES_RULE` of `recording-cache.ts` goes up when the index has to say something else.
- **One file from many encoders** — `writeFilm` encodes nothing. Every encoder describes its pictures in two sets (SPS and PPS), and nearly all of them call theirs number 0. `FilmSets` gives each pair that differs numbers of its own, which every picture then names, and all of them stand in the file's one head. `inOneColour` has ffmpeg change that head once, for the same colours and the film's rate in every set. Pictures and sound go to one ffmpeg as FLV through a pipe, in one pass, with the room for the head kept free at the file's beginning. When something comes that the head doesn't know, such as x264 in the middle of an export, the file is begun anew. Why this way: [ADR-003](decisions/ADR-003-the-page-draws-a-film-and-an-engine-beside-workbench-makes-the-file.md).
- **While the parts are made** — The file is written meanwhile, in the film's order. Every part is read whole and its SHA-256 compared before a byte of it is used. A damaged one, one that is gone, or a run that its recording doesn't give is told as `Damaged` and made again. Up to 100 MB of pictures go ahead of a part of the sound that isn't there yet.
- **Sound** — `sound-mix.ts` and `sound-effects.ts` apply the same lane, group and master controls to both playback and export. The page and engine share the source and cases byte for byte. Tests in each repository check their SHA-256 digests. Pitch and speed changes are prepared before mixing. The limiter caps the result at -1.5 dB.
- **Sound in parts** — `FilmSoundParts` cuts the sound into parts of 60.8 seconds on the film's clock, a whole number of AAC pieces. The engine makes several at once, beside the pictures. Each is mixed from 2 seconds before it on and encoded with some pieces more on either side, which are left out, so nobody hears a join. What stands before a change is the same file as before, as long as the whole film gets as much louder as it did. What stands behind a cut is made again, because a cut moves it by a time that is no whole number of pieces. Where the pictures take 30 seconds and more, and twice as long as the sound, the sound begins three seconds after the first of them, when they come evenly.
- **How loud** — The order says how much louder the film gets and what the file has to measure. Each part tells its energy and its highest peak, and `film-loudness.ts` reckons from them how loud the film is (BS.1770). When it is off by more than 0.5 dB or has too high a peak, all parts are made again, at most twice, and the file takes the new ones. That goes in steps of 0.5 dB, so one word less rarely changes how the whole film is made. The parts of every try are kept. An order without a loudness, from a page of before, only gets its sounds put together.
- **A voice that isn't clean yet** — An order can name one. The pictures are drawn meanwhile, and only the sound waits. `waitsFor` says "Voice" then, the time left is unknown, and the wait doesn't count for the speed of an export. The page couldn't know how loud that voice would be, so `soundOf` in `export-sound.ts` has it measured and sets it right.
- **The check** — Before a file gets its name, `check` compares it with what it was made of (`ExportCheck`): the number of its pictures and the time of each, how long its sound is, and at up to eight places five decoded pictures and two seconds of the encoded sound. The places are joins: at the beginning, in the middle and at the end, and the first and last one of every recording that was never copied from before. A wrong file is made once more with nothing copied (`isMadeAgain`). What stood at the wrong places isn't used again. One that is wrong twice fails (`cameOutWrong`).
- **What is left of it** — In the founder's folder the files have a name that starts with a dot until they are whole. SRT and VTT files stand beside the video when there are lines. A cancelled or failed export leaves no file. An interrupted export is stopped. At the next start its partial destination is cleared and the page can ask to continue using its finished parts.
- **Room** — `roomFor` counts the file in the founder's folder and, on Workbench's disk, the parts that aren't there yet; on one disk both are added up. Finished parts that this film doesn't need count as free, and as many go as the export needs, the longest unused first. A disk that fills up all the same is named with what the largest possible file would still need.
- **The time** — `exports.estimate` answers before the press how long an export would take, how large its file gets, what room it needs, how much has to be drawn, and whether every part of the last one is still here. `ExportPace` remembers how fast this computer draws, mixes and writes. `ExportProgress` goes by what the export at hand does itself as soon as three seconds of a kind of work are measured. The share never goes back. The clock stands while the computer sleeps, while no page is there to draw, and while a voice is cleaned.
- **An order of an older page** — Its stretches have no keys. They are asked for one by one (event `stretch`) and kept nowhere. Its share stands at `PICTURES_DONE_PERCENT` of the contract once all pictures are done, by which that page says what it waits for.
- The page goes on drawing while its tab is hidden or the window is minimised, for as long as somebody needs that (`DrawingPages`): an export, or an agent that looks.

**Finished parts**

- `KeptParts` holds the rules, and `SqlitePartStore` the files with their list, in SQLite (`TABLES` in `part-store.ts`).
- **How long they stay** — All together take at most 20 GB, and the longest unused go first. A use is an export or an offer that names the part. What an export needs stays until its file is whole. When one video's parts alone are more than fit, the rest lies in the folder of that export and goes with it.
- **Whose they are** — Each part knows the projects that use it. A copy of a project uses the same ones. After a project is deleted, the parts go that no other project uses, and its finished exports leave the list.
- **What makes all of them worthless** — `partsMaker` names everything on this computer that decides how a part comes out: Chromium, the video tools, the system, the graphics chips with their drivers, and `PARTS_VERSION`, a digest over the engine's files that make parts. When one of them is another, every part goes. So does everything when the list is damaged: parts are only time saved.
- **Clear** — It takes every part. A recording that once made a file wrong stays remembered until the parts have another maker. A part that another program holds open stays with its size, so that it can be cleared again.

```mermaid
erDiagram
    parts {
        text key PK
        text ending "h264 or aac"
        integer bytes
        text sha256
        text about "How loud a part of the sound is"
        integer used_at
    }
    uses {
        text project PK
        text key PK, FK
    }
    exports {
        text id PK
        text project
        integer part_count
    }
    made_of {
        text export PK, FK
        text key PK, FK
    }
    kept {
        text name PK "maker"
        text value
    }
    not_copied {
        text fingerprint PK "A file came out wrong with its pictures"
    }
    copied_right {
        text fingerprint PK "A file came out right with them"
    }
    parts ||--o{ uses : "used by a project"
    parts ||--o{ made_of : "in a finished video"
    exports ||--o{ made_of : "made of"
```

**Made ahead**

- The page offers its project's stretches with `ahead.begin`. `MakingAhead` accepts a priority order and can work on a subset. Its events say which indexes are playable. `ahead.stop` with `keepsPlaying` leaves prepared pictures available for playback.
- Whatever somebody waits for goes first: an export, words that are written down, a voice that is cleaned, a camera that is lined up, an agent that looks, or a copy that is watched. An empty list tells the page to stop, and it goes on when that is over. An export begins only once no part is written here any more.
- It needs 10 GB of free disk, and looks again every minute. x264 runs below every other program for it.
- Only the page that offered hears of it, and the offer ends with that page, with a newer one and with **Clear**. It keeps no window awake, and a restart doesn't ask because of it.

**An agent's part**

- `packages/contracts/src/video-actions.ts:VIDEO_ACTION` names the tools for sessions with Benevox. `VideoAgentTools` checks access to the project. Changing the project folder requires a matching run in the calling tab. `list_video_files`, `put_scene_files` and `get_scene_files` work without navigating to a project page. The agent can use `cut_out_person` for a local file or a project asset. The founder approves any necessary download.
- `transcribe_recording` names a recording or a project's sound. For the latter, `agentWords` names the Studio file id and the page saves the words for track zero with automatic language detection. An intro or outro of a look is excluded.
- `see_video`, `check_video`, `compare_pictures` and `hear_video` request pictures, findings, comparisons and measured sound. Local files can be compared on the computer. Workbench asks the page to draw project content. `look_at_moments` also supports a look or one of its pieces. `photograph_page` has its own public-page boundary.
- `export_video` asks the page for an order. `follow_export` can monitor, stop or continue an export. An initial cut precludes export. Completed exports report `tookSeconds` and `secondsMadeAgain`.
- `ProjectPages` identifies the project shown in the product view. Operations needing that project's page can open it once from the foreground tab. `RequestGuard` distinguishes the member leaving from an agent navigating. Once the member leaves, `AgentWork.pageRefusalFor` blocks actions that could take them back. A caller that waits for the page can get `ProjectClosed` after 90 seconds and retry.

**A website as a picture** — `photograph_page` draws a public page for an agent that makes a brand from a website, because Codex's own shell may not start a browser in a tab. `PhotoWindow` is hidden, has no preload, no rights, nobody signed in and storage in memory that is emptied after each page. All it asks for goes through `PublicNet`, a proxy of its own that connects to public addresses on port 443 and to nothing else: it looks a name up itself and connects to the address that it judged, so no page reaches this computer or its network, also not by a name that changes its address. A message box of the page is closed, a certificate of this computer is never given, and a page that leads on to another one is drawn once it rests, after 20 seconds at most.

**A member who never opens Benevox** — Nothing of the editor runs or stands on the disk for them: no engine, no folder, and no browser storage of Benevox. `kyiaku-media://` is answered from the first page of Benevox on, and the storage for the download is made with it.

**Opened from outside** — `kyiaku-workbench://benevox/dashboard/editor`, with or without `/projects/<id>`, opens that page in Benevox's tab, after the sign-in when nobody is signed in. `linkFrom` in `apps/desktop/src/domain/open-link.ts` takes no other address, because anybody can write such a link. Each channel has [a scheme of its own](#channels-and-releases). On Windows the installed program registers it at its start, on Linux the package does.

**On the disk** — In `video/` of the app data folder:

| Name | Holds | Removing Workbench |
| --- | --- | --- |
| `tools/<version>/` | The video tools | Takes it |
| `cache/<fingerprint>/` | What was worked out from a file, cleaned voices included | Takes it |
| `person/` | Optional runtime, clip models, photograph model and work in flight | Takes it |
| `scene-code/` | Member and project source cache. The normal cleanup discards old entries | Leaves it |
| `scene-files.json` and `made/` | Local asset references, usage and project-owned media, including completed cut-outs | Leaves them |
| `sight/` | Local inspection pictures when no destination was supplied | Leaves it |
| `looks/<fingerprint>/` | Files of looks that came from Benevox. Over 10 GB the longest unused go, at the start and after each new one, but none that was used within 90 days. **Clear** and removing the video tools leave them | Takes it |
| `sample/<fingerprint>/` | The sample, copied out of the tools, so projects made from it survive their removal | Takes it |
| `files.json` | The paths of the recordings, cameras' files and clips among them, in the form that every older Workbench reads | Leaves it |
| `added-files.json` | The paths of pictures and sounds, and what each file was last used for | Leaves it |
| `pasted/<hash>/` | Pictures that were pasted. They are nowhere else | Leaves it |
| `habits.json` | This Workbench's random id, whether a page asked for the video tools, the export folder, and how fast this computer drew, mixed and wrote in the last exports | Leaves it |
| `parts/<first two letters>/<key>.h264` and `.aac`, `parts/parts.db` | The finished parts of videos and their list, at most 20 GB. One that is still written ends in `.part` | Takes it |
| `exports/<id>/` | What isn't kept of the video that is made: parts that found no place among the finished ones, and stretches without a key | Takes it |
| `exports.json` | The exports: those under way, the last one of each project, its last finished one in each size, and those that Benevox hasn't heard of yet | Leaves it |
| `other-exports.json` and `stopped-exports.json` | Additional formats or sizes and resumable export orders | Leaves them |
| `projects/<id>.jpg` | The picture of a project for the list | Leaves it |

### Open points for the owner

The owner answered the four points of 20 December on 21 December. The strip of console messages (folded older messages), publishing on the sites, the memory of the links and the sites' navigation (decision R, the published navigation contract with the router as fallback) are settled, see [Console messages](#console-messages), [what only the member may do on a site](#session-tools), [the link](#session-tools) and [the site's own navigation](#session-tools).

- **Site clicks that stay stopped** — Payments and billing, inviting or removing people and changing roles, and the platform's administration still stop an agent's click or typing, until the owner says otherwise.

### Known limits

- **Not proven live** — A switch of the account on a real site, because there is one test login per site. The fake-product switch is proven. Marks and the full change of a field on Mentat and Benevox pages. Real agents in their interactive full screen while the strip grows and shrinks the terminal. How a real model chooses `show_list` and `ask`. A real screen reader. A WSL tab.
- **macOS** — Not tested: its keys, login shells and launcher script. The code is written, not verified. PowerShell 7 was not installed on the test computer either.
- **Marks per tab** — They are not kept per console tab on screen. A session that goes behind leaves its marks drawn until it removes them or ends. The member removes them with Reload website.
- **A session behind** — It can't read the page either, not only change it.
- **Shells** — A shell whose own files replace or end it, such as a `.bashrc` with `exec fish`, doesn't start the agent by itself, and the member types it. After an agent is killed from outside, plain `sh` on Linux can keep the terminal in raw mode, as in any terminal. A program started from a tab, such as an editor, can have the `claude` typed in its own terminal counted as that tab's agent while the tab is free.
- **Claude Code before 2.1.295** — It doesn't report its state, so closing its tab always asks, the tab shows no working mark, and no page can hand it a request.
- **Pages that the sites don't refresh yet** — Fuseki's items list and roadmap, and Benevox's paged lists (articles, comments), wiki tree, site settings and editor answer a refresh with "unsupported-page", so they still load anew after a tool's change. The contract is proven against a fake site that implements it. On the live sites it works once their change is deployed; until then they take the router fallback, and `tests/live/speed.spec.ts` names the way each sample took.
- **Fuseki's dialog** — Its own navigation opens an item in a dialog over the page that was there. The outline is right, the hidden copy behind doesn't count, but it looks unlike a fully loaded item page. A record that is denied now has its page opened while the product is asked, so the site shows its own message beside the console's "Access denied".
- **Agent and person on Fuseki** — Fuseki records what an agent changes with its tools as an agent's, because its tool server exchanges the site's token before a write. What an agent clicks or types on the site shows as the person's.
- **Ends of a list** — A tab keeps its latest 40 lists and 40 questions. At 300 px and less a long code ends in an ellipsis, and the full code stands in the row's description.
- **Routines** — The computer has to be on, awake, connected and signed in. A routine kept for an account that never signs in again can be unticked only as that account. A plugin's entry that couldn't be removed is no longer named after a restart; it starts nothing. While the window is closed, the site of a product without a routine here is asked only when a run begins. If that is more than 30 days after its last use, its sign-in has ended and the agent works without its tools.
- **Routines on macOS** — Clicking the Dock icon opens no window while Workbench runs without one.
- **Video editing** — There are no video tools for macOS. Those for arm64 are built by the release workflow and were never tried on such a computer. The exports were tried on one Windows computer with its Intel and NVIDIA chips, and with encoding on the chip turned off. AMD and Linux with the real page weren't. The line that cleans a voice was run with ffmpeg's builds for Linux, x64 and an emulated arm64, and gave the same sound as on Windows. An export that finds no room for the full-size copy of an HDR recording says only that it could not be made. HDR comes out a little darker than the same picture in normal colours. For an animated WebP, `readPicture` reads canvas dimensions and checks the first rectangle.
- **Looks** — Programs, files of looks and `photograph_page` were tried on one Windows computer with its NVIDIA chip, never on macOS and not on a computer without a video chip. A second computer was tried only by emptying the folder of looks.
- **Quick exports** — A copied run begins only with a whole picture, so a recording that has one only every 250 pictures gains less: behind each cut four seconds are drawn on average, at 30 pictures a second. After a video that waited for its clean voice, the next export makes the sound once more. A recording that once made a file wrong is drawn until the parts have another maker, also after **Clear**. After the graphics process ended three times, Chromium offers no video chip any more, and exports go on with x264 until Workbench is started again. VLC 3.0 leaves out the last picture of every file, also of one that a single encoder made.
- **Sound of a video** — A camera was lined up in made files only, never in one of a real camera. A loud fan close to the microphone stays under the words, even in Strong; only the pauses are quiet. In a recording that is quiet already, a stronger cleaning takes hardly more noise away than a lighter one. One voice in two microphones is reckoned too loud beforehand, by 2.2 dB in one measured film. The engine sets the finished file right, so the preview can be louder than the file.
- **A request to an agent** — What stands in an agent's line, and some of what it does, is read from its screen, so a new version can change that. What was tried is under [Tried with both agents](#tried-with-both-agents): no other theme, no vi mode and nothing on macOS. When not all the words are seen in the line, or no work follows Enter, they stay there and the page hears `NotStarted`. That happened once with Codex without a known cause, and not again in ten tries. Claude Code tries again for about three minutes when its service fails or can't be reached, and counts as working until then. After a restart Workbench no longer knows which agent was chosen for a project, or which one worked there.
- **Workbench that was first installed as 0.1.3 or older** — An update in place changes neither the installed package nor its removal hooks, which knew no video editing. Removing such a copy leaves `video/` with its gigabytes, and on Windows the registry entry of the links. On Linux its package registers no links and doesn't ask for `libgomp1`, without which whisper-cli doesn't start. Installing the newest package over it puts all of that right.
- **How well it hears** — "Um" and "uh" are written down in English only, and fewer are found where people talk in a meeting, see [ADR-003](decisions/ADR-003-the-page-draws-a-film-and-an-engine-beside-workbench-makes-the-file.md). Beside other busy programs writing down took up to 13 times as long, because the threads of whisper-cli wait for each other. A lower priority makes that worse, so it runs at the normal one.

### Usage measures

Workbench sends nothing until `WORKBENCH_TRACKING_URL` names a collector on that computer. No build sets it. The address must be https, or http on the computer itself.

- `Metrics` in `apps/desktop/src/application/metrics.ts` records events. `HttpTracking` in `apps/desktop/src/infrastructure/tracking.ts` posts each one as JSON and expects status 202.
- **What an event holds** — `metricSchema` in `packages/contracts/src/metrics.ts` is the complete list: a kind, a time, a setup stage and SHA-256 pseudonyms. It has no field for text, so a prompt, title, address or account name can't get in.
- **Failure** — The member never waits for the collector or hears of it. Up to 200 events wait in memory until the next event is sent or Workbench closes.
- **Repeats** — A repeat has the same `eventId`. The collector may keep both, because the report counts each once.
- **Member** — `memberKey` is the SHA-256 of `mentat:<account>`, with the product's own name and the account's `sub` in its sign-in realm. The product's agent server sees the same `sub`, so its usage can be joined without names.
- **Active** — Once a week for each account, while an agent runs in a tab. A routine's agent isn't counted. It counts the accounts signed in on the product sites, which the agent acts as too. Typing in the terminal counts as work. A site that came back to its sign-in page counts nobody.
- **Saved and shown** — `RevealChange` calls the `WriteMeasures` port with the receipt's `runId` and `operationId`. The run is the agent's session. A change is saved as soon as its product confirmed it, and shown only after its own record was outlined in front of the member, by itself or after a press on the result. A record that was only shown isn't a change. An edit of a video counts as neither, because nothing opens by itself for it. A delete gets no receipt and counts as neither, because nothing is left to show.

`pnpm usage [--week 2026-12-14] <events.jsonl> [agent-uses.jsonl]` gives an analyst the week's numbers. Weeks start on Monday, UTC. Each line of the second file is `{"memberKey", "atUtc"}` for one use of a product's agent server.

| Measure | Counts |
| --- | --- |
| Weekly use | Accounts with an `active` event among the accounts that used the agent server that week |
| First session | New installations of that week that ever opened a checked agent |
| Last setup step | Where the other new installations stopped |
| Shown in place | Runs with a shown change among the runs that saved something |

A measure without anybody to count says "No data".

**Missing before members can be measured:**

- Kyiaku's tracking service takes only its nine marketing events, with the API key of a site's server. A key inside a desktop app would be public. It passes events on to ad platforms and has no field for a stage or run. It needs a route of its own for a desktop app.
- No product publishes which accounts used its agent server in a week.
- No screen asks the member to agree. Decide on one before a build names a collector.

## Core Flows

### Compare projects and show a change

- A member asks the terminal agent to compare Mentat findings with the Fuseki backlog, then open a relevant Benevox item. The same flow works with a single product.

```mermaid
sequenceDiagram
    actor M as Member
    participant H as Desktop host
    participant A as Interactive agent
    participant P as Product MCP servers
    participant B as Page tools
    participant V as Product view
    M->>H: Launch chosen profile and request comparison
    H->>A: Start terminal with verified connections and local tools
    loop Each requested product and project
        A->>B: Read in a project
        B->>P: Pass on as the account on the product's tab
        P-->>B: Authorized records or access gap
        B-->>A: Answer under its product and project
    end
    A-->>M: Report sources and missing access
    opt Member requests a change
        A->>B: Submit scoped edit the agent may make
        B->>P: Pass on once
        P-->>A: Saved record and focus address, through the page tools
        B->>H: Validate the record's address and select its tab
        H->>V: Navigate under the correct realm
        V-->>B: Current document and matching data-entity
        B->>V: Scroll and outline the unique record
        B-->>M: Change message in the console, with the line or the reason
    end
```

- Validate the origin, route and focus identity before switching views. Recheck the destination after redirects. Wait for the product to materialize the intended record, including virtualized rows.
- If the write succeeded but the target is missing, ambiguous or stale, report the saved change and offer the validated link. Never replay a write to fix a reveal failure or highlight a nearby record.
- Measure saved interactive runs and successful reveals separately. Count a reveal only when the intended identity is visible. Use the [delivery plan](../../product/delivery-plan.md) for positive and denied-access scenarios.

### A routine runs at its scheduled time

The product decides that a time is due and that it runs once. The computer that the member chose does the work, here with Workbench's window closed.

```mermaid
sequenceDiagram
    participant H as Helper
    participant W as Workbench without its window
    participant P as Product
    participant A as Claude Code or Codex
    participant X as Another computer or a plugin's entry
    W->>H: wake.json with the next contact, 4 minutes away at most
    W->>W: End, because nothing runs or waits
    H->>W: Start with --background at that time
    W->>P: contact as the account that turned the routine on
    P-->>W: What is due here, the next times
    opt Something else asks for the same routine
        X->>P: Ask for the scheduled time
        P-->>X: Refused: the routine runs on this computer
    end
    W->>P: claim with a key
    P->>P: One start for the scheduled time, its run opened
    P-->>W: The start and the text that the agent begins with
    W->>P: begin
    W->>A: Start once, with the products' tools and no page
    A->>P: Work, then end the run with its report
    loop Every 2 minutes
        W->>P: contact: this start still runs
        P-->>W: Goes on, or has to stop
    end
    A-->>W: Ends by itself
    W->>P: end
    P-->>P: Completed, or failed when no report came
    W->>H: wake.json with the next contact
```

- **What the product decides** — The scheduled time, also across a clock change; that it may start for 15 minutes; that a time nobody ran is missed, with its reason; that a computer silent for 15 minutes isn't reachable; and that a run whose computer went silent for 10 minutes has failed. The limits stand in the contract file.
- **What was missed** — A computer that was off, asleep or signed out gets one catch-up at its next contact, however many times passed. Nothing is made up for while a routine is off.
- **What a routine may not do** — See or move the member's page. A step that a person decides is raised in the product's inbox, and the row says "Waiting for you".

### An agent works on a video

A founder asks an open agent for something from the page of their project, and can stop it there.

```mermaid
sequenceDiagram
    actor F as Founder
    participant P as Benevox's page
    participant W as Workbench
    participant A as Agent in a tab
    participant B as Benevox's service
    P->>W: agents.list
    W-->>P: Which agents are open, and which one is free
    F->>P: Send the request
    P->>W: agents.send with one line
    alt The agent rests and nothing stands in its line
        W->>A: The line, then Enter once all of it is seen
        A-->>W: It works
        W-->>P: Sent
    else
        W-->>P: Busy, UnsentText, Gone or NotStarted
    end
    A->>W: start_run on the project
    W->>B: Pass on as the account on Benevox's tab
    B-->>W: The run, by which Workbench knows the work of this tab
    W-->>A: The same answer
    loop Until the run ends
        A->>W: An edit
        W->>B: Pass on
        W-->>F: A line in the console that opens nothing by itself
        A->>W: look_at_moments
        alt The project is open
            W->>P: Draw these moments
            P-->>W: Pictures
            W-->>A: Pictures
        else The founder left it
            W-->>A: ProjectClosed, after up to 90 seconds
        end
        W->>B: The agent works, or waits for an answer or for the project
    end
    opt The founder stops it
        F->>P: Stop
        P->>W: agents.stop
        W->>A: Escape
        W-->>A: Refuse every later call of this run
    end
    opt The agent is gone, failed or rests with its work not ended
        W->>B: Why its work ended
    end
```

- The page never hears what stands in a tab. What each step refuses and how long it waits: [Video editing](#video-editing).

### A folder becomes a motion video

```mermaid
sequenceDiagram
    actor Member
    participant Agent as Agent in a tab
    participant Desk as Video editor link
    participant Files as Local project files
    participant Studio
    participant Page as Benevox page
    participant Scene as Isolated window
    participant Engine as Video engine
    Agent->>Desk: put_scene_files for the active run
    Desk->>Files: Check files and keep private copies of media
    Files-->>Desk: Local identities and media facts
    Desk->>Studio: Send missing text and update the project folder
    Studio-->>Desk: Project file ids and version
    Desk-->>Agent: Paths, file ids and upload results
    Page->>Desk: Open the scene with a file map
    Desk->>Scene: Create an isolated origin
    Desk-->>Page: Private port and missing names
    Page->>Scene: Draw at the requested time
    Scene-->>Page: Picture
    Member->>Page: Export a film or selection
    Page->>Desk: Order, picture stream and sound controls
    Desk->>Engine: Prepare, mix, join and check
    Engine-->>Desk: Checked job result
    Desk->>Files: Give the output its final name
    Desk-->>Page: Finished file
```

### A recording becomes a finished video

```mermaid
sequenceDiagram
    actor F as Founder
    participant P as Benevox's page
    participant W as Workbench
    participant E as Video engine
    participant B as Benevox's service
    F->>P: Add your recording
    P->>W: recordings.pick
    W->>E: read
    E-->>W: Length, size, sounds, fingerprint
    W-->>P: An id and the facts, no path
    P->>W: GET kyiaku-media://key/recording/id, by range
    P->>W: words.write
    loop Each part
        W->>E: listen
        E-->>W: Words and pauses
        W-->>P: The part, after it was kept
    end
    F->>P: Delete words
    P->>B: The change, no picture and no sound
    opt A camera's file, a picture, a clip or music
        F->>P: Add it
        P->>W: files.pick
        W->>E: read, readPicture or readSound
        W-->>P: An id and the facts, no path
        opt A camera's file
            P->>W: camera.lineUp
            W->>E: lineUp
            W-->>P: Where it stands, or that the files share no sound
        end
    end
    opt Clean voice
        P->>W: voice.clean
        W->>E: clean, below every other program
        W-->>P: Which share is done, then that it is there
        P->>W: GET kyiaku-media://key/voice/id/track/strength, by range
    end
    P->>W: GET kyiaku-media://key/pictures/id
    W->>E: pictures, once for each recording
    W-->>P: Which pictures can be copied
    opt The founder rests
        P->>W: ahead.begin with the stretches and their keys
        W-->>P: Draw what is neither here nor in a recording
        P->>W: H.264 of each, which is kept by its key
    end
    F->>P: Export the video
    P->>W: exports.start with stretches, keys, sounds, loudness, files and lines
    W->>E: film, which waits for its parts and writes each in its turn
    par The pictures that are missing
        W-->>P: Draw these
        P->>W: H.264, or whole pictures through a port
        W->>E: stretch
        W->>W: Keep the part
        W->>E: It is there
    and The sound
        W->>W: Wait for a voice that isn't clean yet
        loop Each part that isn't here, several at once
            W->>E: soundPart
            E-->>W: The part, and how loud it is
            W->>E: It is there
        end
        W->>W: Reckon how loud the film is, and have all parts made again when it is off
    end
    opt A part is damaged or gone
        E-->>W: Damaged
        W->>W: Have it made again
    end
    E-->>W: One file with its sound, and the subtitles
    W->>E: check
    opt It isn't what it was made of
        W->>W: Make it once more with nothing copied
    end
    W-->>P: Completed
```

- Benevox applies the changes. Workbench knows neither a cut nor what a project shows: it hears of stretches and their keys, sounds, files and lines.

## Tech Stack

| Area | Choice | Version policy |
| --- | --- | --- |
| Workspace | pnpm 9, TypeScript 6, Node 24 | Exact versions in each `package.json` and the lockfile. TypeScript 7 waits for typescript-eslint |
| Desktop | Electron 45, React 19 and Vite 8 | Change together after the native smoke test |
| Terminal | xterm.js and node-pty | Rebuild and verify native binaries per Electron ABI, platform and architecture |
| Video | ffmpeg 8.1 with x264, whisper.cpp 1.9.6 with Whisper small q8_0, Silero VAD 6.2.0 | Each file pinned by SHA-256 in `packaging/video-tools/sources.ts`, apart from Workbench's own version |
| Clean voice | ffmpeg's `arnndn` with RNNoise's model `std.rnnn` | The model is part of the program, in `packages/video-engine/src/voice-model.ts` |
| Speed and pitch | Signalsmith Stretch 1.3.2 in the engine | Pinned dependency in `packages/video-engine/package.json` and the lockfile |
| Person cut-outs | ONNX Runtime 1.31.1, Longpipe XL and BiRefNet portrait | `packaging/person-tools/sources.ts` pins addresses and SHA-256 values |
| Integration | Product MCP, local MCP and embedded CDP | Test supported agent profiles and the bundled Chromium version |
| Verification | Vitest 5 and Playwright 1.66 | Pinned |
| Release | GitHub Actions on GitHub-hosted runners, electron-builder (NSIS, deb, rpm), GPG and rpmsign | Actions pinned by major version, pnpm 9.15.1 and Node 24 in `release.yml` |

## Key System Wide Architectural Decisions

| Decision | Rationale |
| --- | --- |
| [ADR-001: Workbench runs routines without its window, and the helper only wakes it](decisions/ADR-001-workbench-runs-routines-without-its-window-and-the-helper-only-wakes-it.md) | Two processes on one sign-in renew it against each other, and the token never leaves the main process |
| [ADR-002: Benevox's pages reach this computer through one checked link](decisions/ADR-002-benevox-pages-reach-this-computer-through-one-checked-link.md) | A dropped file's path can be read only in a preload, and one narrow object keeps every other site and frame out. The files of looks come in by it too, and what only the member may decide is stopped by its address |
| [ADR-003: The page draws a film, and an engine beside Workbench makes the file](decisions/ADR-003-the-page-draws-a-film-and-an-engine-beside-workbench-makes-the-file.md) | One drawing path for watching and for the file, and the video chip in the page was the fastest way without a fault. Its sound is one list, mixed by one file of code that both repositories hold. Pictures of several encoders stand in one file that is written in one pass, so its parts can be kept and pictures copied out of a recording. Only what an agent programmed is drawn in a hidden window |
| [ADR-004: A request of a page goes into an agent's tab by the member's press alone](decisions/ADR-004-a-request-of-a-page-goes-into-an-agents-tab-by-the-members-press-alone.md) | Whoever can type to an agent has the member's files and programs. A pasted line and Enter is what a member does, and neither agent has a settled way for another program |

- The approved design uses Clean Architecture with constructor injection for application services and functional React views.
- One signed distribution updates the desktop and helper together. A restart for an update names what it ends, a running routine included, and waits for the member's yes.
- On removal, unregister only Workbench startup and helper resources. Leave independently installed agents, profiles, credentials and plugin schedules intact.
- A push to `main` or `dev` releases, and the workflow makes the tag. `dev` reaches `main` by fast-forward only. Windows and Linux are released, Windows unsigned, see [Channels and releases](#channels-and-releases). Still to verify: Windows signing, macOS builds, signing and notarization, publisher terms, browser redirects and restricted-device recovery on supported targets.
- The products own authorization, focused navigation and the starts of routines. A change of `routine-runner` is one piece of work in four repositories, because each tests the same bytes of the contract file. A change of the editor's link, or of the mixer of its sounds, is one piece of work in two, for the same reason, and the Workbench that knows it is released first. The products' servers are deployed before the Workbench that needs them.
