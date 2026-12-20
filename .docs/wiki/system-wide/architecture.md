# Workbench architecture

## System Overview

- Workbench lets members direct a terminal agent across the product sites they use. The agent can gather evidence from several projects, operate the page beside the member and reveal a saved record.
- **Status** — [KWB-5](https://fuseki.dev/dashboard/items/KWB-5) is building the desktop for [KWB-1](https://fuseki.dev/dashboard/items/KWB-1). Setup checks, verified agent installation, sign-in to both agents, an interactive agent session, postponed setup, the optional tools last30days and Treg, product tabs with their sign-ins, each agent's own access to Mentat and Fuseki, tools for the page and the products inside a session, showing saved changes in place, approved deletes, the idle helper, usage measures, updates and removal exist. Scheduled jobs are still planned. Product interfaces described below are contracts to verify with their owners.
- **MVP** — [KWB-2](https://fuseki.dev/dashboard/items/KWB-2) supplies the desktop, guided setup and interactive controls. [KWB-3](https://fuseki.dev/dashboard/items/KWB-3) supplies automatic execution and the scanner handoff. Both must ship.
- **Later** — [KWB-4](https://fuseki.dev/dashboard/items/KWB-4) delivers a Benevox frame, element and message to the intended agent through a supported channel or text fallback. The editor stays in Benevox.

## L1: System Context

```mermaid
C4Context
    title Workbench and its neighbours
    Person(member, "Member", "New or returning builder, marketer or video creator")
    Person(operator, "Scanner operator", "Mentat platform administrator")
    System(wb, "Workbench", "Desktop and one per-user helper")
    System_Ext(agent, "Claude Code or Codex", "Member account and model allowance")
    System_Ext(identity, "Identity providers", "Product and provider sign-in")
    System_Ext(products, "Mentat, Fuseki and Benevox", "Sites, project data, permissions and runs")
    System_Ext(tools, "last30days and Treg", "Optional research")
    System_Ext(alternates, "Plugins and scanner listener", "Independent executors")
    System_Ext(distribution, "Release and publisher sources", "Signed releases and official tools")
    Rel(member, wb, "Directs and reviews work")
    Rel(operator, wb, "Chooses scanner handoff")
    Rel(wb, agent, "Launches selected local profile")
    Rel(wb, identity, "Starts sign-in")
    Rel(wb, products, "Displays pages and coordinates runs")
    Rel(agent, products, "Uses authorized product MCP tools")
    Rel(agent, tools, "Uses connected tools")
    Rel(alternates, products, "Claims work and reports results")
    Rel(wb, distribution, "Verifies packages")
```

### External Integrations

| Owner | Direction | Exchange | Boundary |
| --- | --- | --- | --- |
| Mentat | Both | Evidence, segments, all BI routines, world scanner | Web, product MCP and product APIs |
| Fuseki | Both | Projects, work items, project routines and changes | Web, product MCP and product APIs |
| Benevox | Both | Channels, content, routines and later frame context | Web, product MCP and product APIs |
| Identity providers | Both | Separate realm, agent provider and MCP consent flows | Supported authorization flow, system browser where required |
| Claude Code and Codex | Both | Interactive terminal or isolated single-job worker | Provider-supported profile and session configuration |
| last30days and Treg | Outbound | Agent skill or plugin, hosted MCP respectively | Verify profile, runtime and grants independently of spending |
| Independent plugins and dedicated listener | Indirect | Competing claims and recovery | Product authorities, no dependency on the desktop |
| A collector named on this computer | Outbound | [Usage events](#usage-measures) | Off by default. Kyiaku's tracking service can't take them |
| Publishers and release host | Inbound | Official installers and signed updates | Validate publisher, platform, integrity and requested changes |

## L2: Subsystem Overview

```mermaid
flowchart LR
    person([Member])
    subgraph Desktop["Electron desktop"]
        shell["Workspace UI"]
        host["Desktop host"]
        bridge["Interactive page tools"]
        sites["Isolated product views"]
    end
    subgraph Local["Member processes"]
        terminal["Interactive agent in real shell"]
        helper["Per-user helper"]
        worker["Isolated job agent"]
    end
    state[("Device settings")]
    sessions[("Realm partitions")]
    products["Product sites, MCP and APIs"]
    person --> shell
    shell <-->|"Typed IPC"| host
    host <-->|"PTY"| terminal
    terminal -->|"Session MCP"| bridge
    bridge -->|"Approved CDP actions"| sites
    host -->|"View lifecycle"| sites
    host --> state
    sites --> sessions
    sites -->|"HTTPS"| products
    bridge -->|"Product MCP"| products
    host <-->|"Per-user IPC"| helper
    helper -->|"Claim and report"| products
    helper -->|"Authorized job"| worker
    worker -->|"Scoped product access"| products
```

### Subsystem Responsibility Matrix

| Planned subsystem | Responsibility | Owns | Publishes | Consumes | Technology |
| --- | --- | --- | --- | --- | --- |
| Workspace UI | Terminal, setup, approvals and device status | Transient view state | Member intents | Typed results and events | React, Vite, xterm.js |
| Desktop host | Shell, setup, realm sessions and process lifecycle | Profile references, device preferences and live session bindings | Narrow commands and status | Installed tool probes and user choices | Electron main, node-pty |
| Interactive page tools | Show records in place, mediate visible-page actions and pass product tools on | Ephemeral session capabilities | Local MCP tools | Authorized session, selected view and the agent's own grants | TypeScript, MCP, CDP |
| Product views | Render each eligible site | Realm-specific browser storage | Page readiness and focus targets | Product web content | Electron WebContentsView |
| Helper | Register device, check readiness and coordinate jobs | Device identity reference and recovery pointers | Availability and progress | Confirmed assignments and live claims | Per-user TypeScript process |
| Job agent | Execute a single authorized operation | Isolated work context | Checkpoints and outcomes | Scoped tools and current instructions | Local Claude Code or Codex |

- One pnpm workspace builds two independently running programs shipped together. The helper survives window closure. Desktop code owns page tools and can run without the helper.
- Shared contracts describe messages. Product adapters declare the realm, exact allowed origins, supported focus addresses and available capabilities. Agent adapters own detection, installation, authentication and launch for each provider.
- Add a product by registering its adapter and contract tests. Missing capabilities stay unavailable. A fourth product requires no change to the terminal, claim policy or existing realms.
- Product services remain authoritative for records, memberships, method versions, schedule assignments, occurrence claims and history. Workbench keeps only local preferences and the references needed to reconnect.

### Communication Patterns

| From | To | Pattern | Transport | Purpose |
| --- | --- | --- | --- | --- |
| Local UI | Desktop host | Async request and reply | Narrow preload API | Start a session, approve a specific action or repair a tool |
| Desktop host | UI | Bounded stream | Typed events | PTY output, progress, failure and cancellation |
| Interactive agent | Page tools | Session-scoped request | Local MCP over stdio through a per-session bridge | Operate the visible site without exposing a debug port |
| Page tools | Product view | Targeted command | Electron debugger attached to the bound web contents | Inspect, capture, navigate, click, type, scroll or outline |
| Desktop host | Helper | Request, reply and status events | Per-user named pipe on Windows or Unix domain socket on macOS and Linux | Control opt-in, check version and show last contact |
| Helper | Product owner | Durable claim and progress updates | Authenticated product API | Resolve due work, recover and report |

### Authorization and window isolation

- Distinguish the agent provider account, browser realm and product MCP grant in every readiness check. Use each provider’s supported authorization and storage. Never turn a browser cookie into an agent credential.
- For each signed-in product, check the selected agent’s MCP access with a read-only request. Reuse valid profiles. Guide missing grants individually. Do not edit unrelated sessions or share the page bridge globally.
- Carry product, account, organization where applicable, project or channel, and stable entity ID through every result. Resolve ambiguous names with the member. Require an explicit target before copying information between projects.
- Product sites run in separate persistent [WebContentsView](https://www.electronjs.org/docs/latest/api/web-contents-view) partitions with sandboxing, context isolation and Node disabled. Reserve privileged preload functions for the local UI. Validate IPC senders and restrict navigation per the [Electron security guidance](https://www.electronjs.org/docs/latest/tutorial/security).
- Issue page control only to an interactive launch. Bind each invocation to the initiating session, realm, visible document and current account. Invalidate stale handles on navigation, sign-out, tab replacement or session exit.
- Use the [Electron debugger](https://www.electronjs.org/docs/latest/api/debugger) internally. Expose bounded operations. Exclude arbitrary scripts, raw debugging commands, credential fields and identity-provider screens from page tools and screenshots.
- Require a trusted member confirmation tied to action, target and current revision for delete or publish. Enforce at the owning product mutation boundary as well as the desktop. Block an ambiguous action when the product cannot enforce approval. Page text cannot grant consent.
- Keep provider and product secrets out of process arguments, prompts, event payloads, logs and telemetry. A background worker gets its own scoped configuration with no interactive bridge, PTY or browser storage.

### Setup and distribution

- `Setup` in `apps/desktop/src/application/setup.ts` runs one operation per tool. A repeated request joins the running one. After a cancelled or failed step it reads the computer again, so the row shows what is really installed. Leaving skips that check. A copy opened while the last one still stops makes it start again once.
- `start` in `packages/agents/src/process.ts` starts every outside program. It stops waiting for output one second after the program ended, because a background program can hold it open. Every request to `codex app-server` ends when the step is cancelled or its time is up.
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
- Publisher requests use their own in-memory Electron session, and so do requests for agent access. Product sites each use a persistent one.
- Chromium fetches a dictionary for its spell checker from Google as soon as a session exists, unless the system brings one. `ownSession` in `apps/desktop/src/infrastructure/own-session.ts` switches the checker off for Workbench's window and its own requests, so Workbench itself never asks for one. Product sites keep theirs, as in any browser, so opening one may fetch the dictionary of the system's language.
- The packaged program is also the helper, started with `--helper`. Release builds turn off `runAsNode` and the inspector. They also end at once with any switch that opens Chromium's remote debugging by port or pipe, because whoever uses it could approve a delete and read product sessions. `main.ts` checks that before it starts, hands over or restarts anything. Test builds accept both for Playwright.
- Windows installs per user with NSIS. Linux ships deb and rpm. `packaging/remove.ts` generates the hooks that end a running helper of any version, delete the one login entry named in `packaging/channel.ts` and take every updated version along. The Windows hook also ends a last program that electron-builder's own check misses. macOS has an uninstall command in the app menu because deleting an app runs no code.

### Updates

The installed program is never changed. Each newer version is a whole app with its own helper, kept beside it. At every start the installed program picks the version that runs, so shortcuts and the startup entry always name the same file.

| System | Versions are kept in | Update file | Checked besides the manifest |
| --- | --- | --- | --- |
| Windows | `versions\` in the installed folder | zip | Authenticode signature of the program |
| Linux | `~/.local/share/<command>/versions/` | tar.gz | Nothing more. Linux programs carry no signature |
| macOS, never run | `~/Library/Application Support/<app id>/versions/` | zip with the whole bundle | Apple team of the bundle |

- **Release** — `packaging/release.ts` signs a manifest with the version, system, architecture, helper protocol and SHA-256 of the file, its size and the size of the program inside. `<command>-<system>-<architecture>.json` on the release host always names the newest one.
- **Trust** — Packaging writes the release host, the public key and the expected program signer into `release-trust.json` inside the app. Test and production builds trust different keys. A test build accepts one untrusted certificate by its thumbprint.
- **Download** — `Updates` in `apps/desktop/src/application/updates.ts` looks at every start and every four hours. It ignores a version that isn't newer. `SignedReleases` checks the manifest's signature and the file's checksum before it unpacks anything. It unpacks from inside the version's folder, because Windows' own `tar` can't open every member's home folder by path. Then it checks the program's own signature, and only then asks the new helper for its version.
- **Disk space** — The download starts only if the file, the unpacked program and 256 MB more fit on the disk. A host can't send more than the signed size. Whatever goes wrong, also when Workbench closes in the middle, the files of that version are removed at once. A disk that others fill meanwhile is named as the cause too, even when it can't take the record. Choosing and starting a version writes nothing, so a full disk doesn't stop it.
- **Restart** — `Restart` in `apps/desktop/src/application/restart.ts` starts at once only if that ends nothing. Otherwise the window first names the running session, an agent whose start is still checked, the list of saved changes, a delete that waits for the member, a step of the setup or the helper's start that would be cancelled, and an agent that updates itself. The member accepts exactly that list. Anything that came later asks again. An approved delete without a confirmed outcome holds the restart back. An agent's own update goes on without Workbench, and until it is done the new window can show that agent as missing. The list of changes lives only in the window, so it goes away, while the changes stay saved in their products. A page's unsaved text isn't checked.
- **Record** — `bundles.json` beside the versions names the one that runs, the one that waits for a restart and the one that failed. A download counts as failed until it is complete, so closing Workbench in the middle shows "Update failed". Retry is the member's choice, and it also counts while a check is still waiting for the release host. A newer release is fetched by itself.
- **Log** — An updated version writes its log where the installed program writes its own. Workbench's own fixed words appear in it. Any other error is named only by its code or kind.
- **Trial** — `passOn` in `apps/desktop/src/infrastructure/updater.ts` tries a waiting version at the next start, unless a newer package was installed by hand. It ends the old helper, by its program file if the helper doesn't answer, keeps a copy of the settings and starts the new app with a hidden window. If the settings can't be copied or the helper can't be ended, nothing is tried and the version waits for the next start. The new app marks itself proven once its page said that it shows the state it was sent and, with background routines on, its helper answered. The record changes only then. The mark in the version's folder counts more than the record, because a full disk can refuse the record for many starts. Until it is proven, a version opens no product site, checks no access of an agent, looks up no delete and reports no use. Stopped while it renews an access, it would lose it.
- **Way back** — If the new app ends, or isn't proven after 90 seconds, the installed program stops it and every program that runs from its folder, restores the settings and starts the previous version. A helper that answers nobody is ended this way too. When the installed program once runs although a newer version is proven, that version stays and is offered for the next restart. Only a proven version that the system can't start is downloaded again. After a power cut the next start does the same. Removing a version's files first ends what still runs from them.
- **Repeated starts** — A lock beside the record lets one start at a time choose or try a version. Only its holder may ask for Electron's single-instance lock, so a second click during a trial can't turn the new version away.
- **Helper** — The startup entry stays as it is. A window that finds no helper, or one of another version, starts its own when the member has turned it on.
- **Copies** — The installed program stays on disk as the way back and as the stable address. It never runs as a second helper, because it passes that start on too.
- **Linux sandbox** — Ubuntu 23.10 and later let Chromium build its sandbox only for paths named in an AppArmor profile. The package's profile names the installed program and the versions folder in every home. A custom `XDG_DATA_HOME` is ignored for that reason. No machine with this restriction was available, so only the profile's syntax is checked.
- **Limits** — "Installed apps" on Windows and the package manager on Linux keep showing the version that was installed by hand. Settings shows the one that runs. A kernel without user namespaces needs the installed package's setuid sandbox, so there an update fails its trial and the installed version stays.

### Background helper

The helper only waits and checks in. `apps/helper` has no code that starts an agent, a schedule or a job.

- **Turning on** — `Presence` in `apps/desktop/src/application/presence.ts` registers the startup entry, runs it and waits for the helper's answer. Only then does it save the consent in `settings.json`. A failed or cancelled start takes all of it back, even when Cancel arrives just after the start ended. A helper that was on before stays on. Why it failed stays on the page until the member asks again, also when Settings checks the helper in the meantime.
- **Turning off** — The startup entry goes first, then the helper ends. The last check-in moves to `settings.json`.
- **Startup entry** — `apps/desktop/src/infrastructure/login-registration.ts` uses a Task Scheduler logon task on Windows, at normal priority and started even while the last helper is still ending, a LaunchAgent on macOS and XDG autostart on Linux. A new autostart entry replaces the old one whole, so a full disk can't empty it. A copy run from source gets its own entry name.
- **Launch** — Windows and macOS start the helper themselves. On Linux a plain child would keep the desktop's open files, so the program starts itself again through Electron's `app.relaunch`, which closes them.
- **Private folder** — `helper/` in the app data folder exists only while the helper is on. It holds the shared secret, the lock and the last check-in. The helper ends when the folder or its own secret is gone, at the latest with its next check-in. A damaged secret counts as none, so Stop and Enable still work.
- **One helper** — Node has no file lock, so `apps/helper/src/infrastructure/lock.ts` holds an exclusive SQLite transaction with its journal in memory. Taking it writes nothing, and the system releases it when the process ends.
- **Conversation** — Node can't name the account behind a pipe or socket. Both sides prove that they know the secret with a fresh random number each. A stranger gets one random number.
- **Availability** — An answer means available, a closed address means unavailable. A helper that says nothing counts as available for 90 seconds after its last check-in. It checks in every 30 seconds.
- **No window** — `main.ts` never lets Electron get ready in helper mode, so Chromium doesn't start. An idle helper takes about 55 MB.
- **Routines** — `ProductRoutines` in `apps/desktop/src/infrastructure/access/` fills the read-only port `RoutineSource` for Mentat and Fuseki. It uses the selected agent's own access and free reads. Benevox gives agents no access, so it has no rows.
- **When routines are read** — Each visit to the page asks the products, apart from the helper's state, for at most 15 seconds. A product that fails is named beside the other's rows.
- **Next time** — Products store a cron line and a time zone. `nextTime` in `packages/products` works out the time, and leaves it out for a routine that its product switched off.
- **Off on this computer** — Every routine shows as off, because nothing can choose a computer for a routine yet. The product's own switch is for everyone, so it never counts as that choice.

On Linux, package removal looks only in `~/.config/autostart`. A member with another `XDG_CONFIG_HOME` keeps an entry that starts nothing, because `TryExec` finds no program.

### Product sites and agent access

- `RealmAccess` in `apps/desktop/src/application/realm-access.ts` decides what a tab may show. `RealmViews` reports which page opened, and `landingOf` in `packages/products` reads the product's answer from its address: its content, its sign-in, or a page without access. Nothing in the page itself is read.
- `settings.json` names the products the member signed in to. At a start, `RealmMemberships` asks each of them who is signed in before its page opens. An ended session keeps its tab and offers Sign in. A lost connection takes nothing away and offers Reload.
- A product's token can outlive the membership, so its site may still open for a removed account. After every sign-in the page stays hidden, and isn't counted or saved, until the product confirmed the member. Without an answer it stays hidden and offers Reload.
- Somebody who never signed in can get an error in place of the sign-in. Workbench names it, and Reload lets the product decide again. Only a kept sign-in can end.
- A revoked membership closes the view, removes the tab and deletes everything the site kept on this computer. The next sign-in therefore starts with the form.
- If `settings.json` can't be written, the window says that the open products may be missing after a restart. Choosing the tab tries again.
- The check uses the site's own session token for one question to the same product. The token is never kept, logged or given to an agent. Workbench also reads the account's identifier from it, which leaves only as a pseudonym in [usage measures](#usage-measures), and compares it before [a delete that an agent asked for on the site](#approved-deletes). It runs again after every page load and when a tab is chosen. Only `hasTenant: false` or status 403 counts as denied. Status 409 counts as admitted, because the test organisation of Mentat gets it while its site works. Any other refusal counts as no answer.
- A page that shows nothing for 30 seconds counts as interrupted. A server error is named instead. Reload asks again for the same address, and "Go to home page" leaves a page that stays broken. A sign-in starts over, because a page that answered a form can't be loaded again.
- Google and GitHub don't sign a member in inside another program. Workbench stops those buttons before the realm sees them, so the form on screen keeps working, and offers the member's own browser. Products have no way to hand that session back, so the tab stays signed out.
- `AccessTool` in `apps/desktop/src/infrastructure/access/` is one row of the checklist for each agent and product. It signs in through the member's browser with PKCE, the product's registered client and its fixed local address, port 8125 for Mentat and 8123 for Fuseki. Only one sign-in waits at a time. A busy port is a failure with Retry.
- `LiveGrants` renews a grant for one use at a time, because a renewal may end the grant before it. Settings, Routines and sessions all go through it. A renewal that began is always kept: ending the session or the check doesn't stop it, and Workbench waits up to 15 seconds for it before it closes.
- Each pair keeps its own refresh token in `access/`, protected by the system's own storage. Linux without a keyring connects nothing. The agent's profile is never changed.
- On Linux Electron also says that it protects a secret while the keyring is locked, and then uses a key that everyone knows. `system-vault.ts` therefore looks at the mark of what was encrypted. Nothing without a real key is written, and a start deletes what an earlier version left like that. Chromium asks the keyring only once, so Workbench has to start again after the member unlocked it.
- The sign-ins of the sites themselves are cookies, and Chromium keeps them. `packaging/package.ts` turns on [cookie encryption](https://www.electronjs.org/docs/latest/tutorial/fuses#cookieencryption), so a package protects them the way any Chromium browser does. With a missing or locked keyring on Linux that is [a key that everyone knows](https://chromium.googlesource.com/chromium/src/+/refs/tags/156.0.8078.159/components/os_crypt/async/browser/posix_key_provider.cc), so they are only as protected as there. A copy run from source keeps them readable.
- An access from before stays while the keyring is missing or locked, and nobody can read it. `GrantStore` then rejects with `VaultClosed`. Settings, Routines, the session's tools and the lookup of a delete name the keyring as the cause, never a missing or denied access. Showing a record needs none of this, because the site has the member's own sign-in.
- Ready means that `server_info` listed the read tool and one free read answered. Access denied means that the product refused the pair. Reconnect then lets the member choose another account.
- `Connections` in `apps/desktop/src/application/connections.ts` tells the window which agents have no grant for which product. It only looks whether one is kept, so it asks neither the product nor the keyring. While the member is signed in to such a product, Workspace offers Connect above its site, which starts the connection in Settings. Not now puts the offer away for that agent and product until Workbench starts again.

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

- `Session` in `apps/desktop/src/application/session.ts` runs one agent at a time, and only after the member asks. It checks the agent again before every start and updates its setup row with the result. The member can cancel a start during that check, and postponing setup cancels it too. A running agent is replaced only after the other one proved ready.
- `Terminals` in `apps/desktop/src/application/terminals.ts` owns every pseudoterminal, for sessions and for sign-in. The window confirms what it has drawn, and a program that prints faster is paused.
- `apps/desktop/src/infrastructure/pty.ts` starts the agent in the member's shell, which the agent then replaces. The session ends with the agent. Closing Workbench closes the terminal and ends what is attached to it. A program the agent detached keeps running, as after closing any terminal. Codex fetches its plugin list that way on Windows.
- Claude Code takes its own program away for some seconds while it updates itself. Ended just then, it leaves the member without the `claude` command. A session therefore gets `DISABLE_AUTOUPDATER` in its settings, and `updateClaude` in `packages/agents/src/claude-code/update.ts` runs `claude update` as a program of its own that closing Workbench never ends. It runs once for each session, and only when `claude doctor` says that the member's updates are on. A version too old to say so isn't updated.
- `InstalledAgents` in `packages/agents/src/installed-agents.ts` knows about a running update. Every row that needs the agent, last30days and Treg included, waits for the program to come back and doesn't call it missing. A check that the update got in the way of runs once more. An update that an earlier start of Workbench left running isn't known.
- The same setting keeps Claude Code from updating its plugins during a session. An update that the member starts inside a session, such as the one Codex offers, still ends with the terminal.
- On Windows node-pty uses the console host it ships. The one in Windows stays behind after each session, and closing it starts a second copy of the packaged program.
- Codex starts with `--no-daemon`. Otherwise it leaves a server running after the session.
- In full screen the first Escape leaves it, also from the terminal. The next one reaches the agent.
- A session works in the `workspace` folder of Workbench's app data. Claude Code asks to trust the home folder again on every start.
- The window keeps each terminal outside React, so its program keeps drawing while the member looks at another screen.

### Session tools

Each session has a tool server named `workbench`. Its tools use the page on screen, and Mentat and Fuseki with the access that the member gave this agent.

- **Link** — `SessionLinks` in `apps/desktop/src/infrastructure/session/` opens a private pipe or socket for each session. The agent starts the Workbench program with `--session`. That copy proves that it knows the session's secret, checks that the window knows it too, and then only passes bytes on. The same conversation protects the helper.
- **Secret** — Every session gets a new one, and it never stands in an argument. Codex gets it as a variable and passes it on by name. Its shell commands would get every variable, so `shell_environment_policy.set` empties this one for them. Claude Code hands its own environment to every program it starts, so there the link reads the secret from a file, and the agent's settings name only that file.
- **An agent that starts itself again** — Claude Code does so with the same arguments after `/tui` and after its question about the fullscreen renderer. Its two settings files therefore stay as long as the session. `SecretFile` keeps the secret's file away while a link is connected and puts it back once none is, and a link that is faster waits for it. In that moment, or after it ended the link by force, another program of the member could read the file. Codex 0.179.0 never starts itself again. It only asks the member to.
- **End** — The secret and every connection end with the agent. Nothing that was still being read comes out.
- **Other product connections** — A session can't use the product servers in the member's own profile. Claude Code gets a deny list for this session. Codex gets each one switched off by name. The names stand in one value, because Codex splits the name of a setting at every dot. `product-bridge.ts` in `packages/agents/src/` also finds local programs that are told to reach a product, such as `npx mcp-remote`, by the address in their arguments and variables. The profile stays as it was. If its servers can't be read, the session doesn't start.
- **Page tools** — `PageTools` in `apps/desktop/src/application/page-tools.ts` works on the page that the member sees, after the product confirmed the member. It checks the page again before an answer leaves. A handle counts for the latest reading of the same address only. A site may keep its controls and change only the query, for example for the next record.
- **What a page gives** — `page-script.ts` collects the visible text and controls in a JavaScript world that the site can't see. Covered and hidden text stays out. Fields for passwords, codes and cards have no name, value or handle, and no picture is taken while one is visible, also inside an embedded page. An embedded page of another site can't be checked, so there is no picture while one is visible.
- **Limits** — One answer holds at most 64 KB of text, 256 controls and a 4 MB picture.
- **Addresses** — `isOpenToAgents` in `packages/products/src/site-agent.ts` opens the content and public pages of the three sites. Sign-in pages and `/api` stay closed, because the session address there answers with the member's token. `navigate` asks before it opens a page. Every tool asks again about the page that is there, because a link or a redirect can lead elsewhere. Only HTML pages count.
- **Unsaved changes** — A page that refuses to be left stays open, and `navigate` and `click` say why. Nobody's input is thrown away.
- **What an agent may do** — `agent-actions.ts` beside each product descriptor names it: the reading tools, the ordinary changes and the few requests a site sends by itself, such as the one that renews the session. Every other tool and request is refused, also one that a product adds later. Each change names its tool together with the requests that the site sends for the same change. Ordinary means creating and editing a Mentat canvas entry, customer segments included, and creating, editing, commenting on and moving a Fuseki work item. Benevox has no ordinary change, so an agent looks around there and saves nothing. One delete for each of Mentat and Fuseki is on the list too, and only [asks the member](#approved-deletes). `tests/fixtures/product-surface.json` lists every tool and writing route of the three products, and its test fails on one that nobody decided about.
- **Requests of a site** — The site can't tell the agent from the member. `RequestGuard` applies the list while the agent was the last to use the page, and for two seconds after it. A page that the agent opened counts as used by it. A page that signs the member in doesn't, because agents can't use it. The refusal names the request and says that the member has to do it.
- **The member's own changes** — They pass, with one exception. A change that comes within two seconds of an agent's action is stopped even after the member pressed something, because it may still be the agent's. The website pane then says so and asks the member to make the change again. The message goes when the member closes it, saves an ordinary change or goes on to another page. A press while the agent's own click, typing or scrolling is still under way counts as the agent's, so a change it causes is stopped without this message.
- **Product tools** — `listTools` in `packages/products/src/proxy.ts` offers a reading tool only when it is on the list and the product marks it read-only. Reading tools stay off the list when they return something secret, such as the private link of an unpublished article, or belong to the operator of Mentat's scanner.
- **Answers** — `Compare` in `apps/desktop/src/application/compare.ts` puts the product and project on every answer. `compare` uses only tools that keep to one project, because any other answer could belong to another one. `ignoresProject` in `access.ts` names the tools that take a project and then go by another id, such as Mentat's `get_history`. Their answers carry no project's name. "Access denied" means that the product said so. An agent without a grant gets `notConnected`, with the place in Settings where the member connects it. A grant that the keyring keeps from being read is a failure with that reason. Fuseki doesn't tell a hidden project from a missing one, so Workbench calls both missing.
- **Finding a project** — `list_sources` gives at most 50 active projects of each product and takes a search, because an answer with thousands is too long for an agent to read. It counts what it left out: more matches, and closed projects, which are archived or, in Mentat, killed. `compare` still reads a closed project that a request names.
- **Lost answers** — When the answer to a change gets lost, the agent hears that nobody knows whether it arrived. Workbench never sends it again.

A server in the member's profile whose own script holds the product's address can't be recognised, so it stays on. A program that the agent starts itself can still ask the agent's memory or use a token it finds elsewhere. Workbench can't prevent that, and the products can't recognise it.

### Showing saved changes

After an agent changed a record, its page opens beside the terminal, the record is outlined, and one line joins it to its title in the console.

- **Receipts** — `GrantedSource` reads the product's own answer to a change with `saved` in each product's `focus.ts`, and never the terminal's text. The console lists the receipts of the latest session below the terminal, at most 100. It lists no reads, unlike the Focus mock. The mock's Website options menu isn't built either: its one entry leads to a saved Benevox video, and agents save nothing there. Benevox gives agents no tools, so only `show` opens its videos.
- **Addresses** — `recordPage` in `packages/products/src/focus.ts` accepts only the exact own page of a Mentat canvas entry, a Fuseki work item or a Benevox video, and rebuilds it from its ids. Anything else is called untrusted and never opens.
- **The mark** — Each product puts `data-entity` with the id from the address on the record. The wiki of each product describes it as a contract. Workbench looks at nothing else on a page. Elements under `aria-hidden="true"` don't count, because a list stays behind an open dialog.
- **Finding a record** — `RevealChange` in `apps/desktop/src/application/reveal-change.ts` always loads the record's own address. The sites don't hear of changes from outside, and their lists may filter, page or leave out the row. No list address shows every record for sure, so there is no "Show in list" command.
- **What the product says** — Before the page opens, `ProductRecords` asks the product for the record as the member who is signed in to its site. 403 is "Access denied", and the page stays closed. A missing record opens its page, where the site explains it. Fuseki and Benevox don't tell missing and hidden apart, so Workbench says missing. A Mentat address without its project is looked up in the project that the member chose last, as the site does. Once the product has a record, `RevealChange` keeps the full address of it for the rest of the session. Every result of that record opens there, whatever project was chosen since and however somebody names the record next.
- **Nothing to outline** — Two matches that stay for a second are "No unique match". A page without a mark for 15 seconds says that the record can't be marked. If the product couldn't be asked before, Workbench asks again first, and says so when it still gets no answer. A later single match is still outlined. If the tab leaves the record's own page before the record was found, the receipt says that another page was opened in its place.
- **Drawing** — `RecordOverlay` runs `mark-script.ts` in a JavaScript world that the site can't see. It draws the outline and the website's half of the line above the page, takes no clicks and changes no element of the site. The outline stops where a menu, notice or fixed bar of the site covers the record, and the line ends where the record can be seen. The window draws the other half up to the divider in `connector.ts`. At a display scale such as 125% both halves and the outline fill whole pixels of the screen, because a line over parts of pixels looks pale. Each side tells the other when its end is out of view, and then neither half is drawn. The result that was opened last stays in view of its list when sizes or results change, together with the reason when its record can't be seen, unless the member scrolled it away. Only the next opening scrolls the list again. `RevealChange` counts the openings, because one that fails at once is over before the window drew it.
- **Order** — Changes open one after another, in turn with the session's page tools. A record that the member chooses comes first, and changes saved before that choice stay in the list without opening.
- **Failures** — A page with unsaved changes stays, and the receipt says so. Workbench never repeats a change to fix its display.

### Approved deletes

An agent can ask to delete a Mentat canvas entry or a Fuseki work item, and nothing else. Every other delete stays refused. Nothing can be published.

- **Two ways to ask** — The agent calls the product's delete tool, or presses the site's own button. `RequestGuard` stops the site's request before it leaves. `AgentDeletes` in `apps/desktop/src/application/agent-deletes.ts` turns both into the same question. The tool call answers once the member decided. A click answers at once, and Workbench loads the page again after the delete. A click that sends several deletes asks about the first one, and its answer names them all.
- **Trusted question** — `Approval` in `apps/desktop/src/application/approval.ts` holds one request at a time and shows it in the console. Only the window's own buttons answer, through the `decide` channel. Settings and Routines say that a question waits and lead to it. The question never takes the keyboard by itself, and its Delete button waits a moment, so typing or a click meant for the terminal approves nothing.
- **Beside the changes** — The question stands below the list of changes, at the bottom of the console. It takes the room it needs first, and the terminal keeps at least four rows of the rest. The list gets what is left, about one result. Where these don't fit together, the question drops its lock and sets its title smaller, which shows as much of it in two lines as in three. In a window that is still too low the question stays, and the list and then the terminal give way. A change that is saved meanwhile doesn't move the question.
- **What an approval is bound to** — The record, its title and revision, the account, the session and ten minutes. An agent can write titles, so a long one is cut short and everything else stays in view. Where a small window can't show it all, Delete waits until the member scrolled to the end. It is used up by the first answer. The end of the session, or an agent that gives up its call, takes the question back. On the site path the site's account must be the one that gave the agent its access.
- **Check before the delete** — `commitDeletion` in `packages/products/src/commit.ts` reads the rights and the record again, also right before the delete. Any difference ends as "Review the record again before deleting." and deletes nothing.
- **Outcome key** — Each approval opens one Mentat run or one Fuseki change set. When the answer gets lost, Workbench closes that key, so nothing can arrive under it later, and reads what it wrote: `get_history` in Mentat, `get_change_set` in Fuseki. It never sends the delete again. Without any answer the console says that the outcome is unknown and offers Check again. It names the cause when the agent lost its access, has another account now, or the keyring is closed.
- **After a restart** — `SentDeletes` in `apps/desktop/src/infrastructure/access/` writes the key to `sent-deletes.json` before the delete leaves. Without that note nothing is sent. It holds the product, the agent, the ids of account, project and record, the record's short name and the key, but no title. The note goes once the outcome is known. Until then every start looks it up and shows the outcome, for a week. A delete that ends while Workbench closes keeps its note, because nobody saw how it ended.
- **Closing the window** — `Closing` in `apps/desktop/src/application/closing.ts` holds the first wish to close while a question waits or an approved delete has no outcome yet. The window then says what closing does: a question goes away and nothing is deleted, and a delete that was sent is shown at the next start. The member closes it with **Close now** or by closing it once more, and **Keep open** takes the wish back. Nothing else holds the window. A system that shuts down, and Quit in the macOS Dock, aren't held either. They end as if the member had closed it: nothing new is deleted.
- **Access** — The delete uses the agent's own access, also when the agent asked on the site. An agent without it, or an account that may not delete, reaches no question.

Limits:

- Fuseki compares no revision on a delete. A change that lands between the last read and the delete goes unseen. Mentat compares its canvas version itself, which counts changes of the whole canvas.
- The delete belongs to Workbench's own run, so it is missing from the run that the agent works in.
- The products can't require this approval. An agent whose shell has a token of its own can still delete without it.

### Usage measures

Workbench sends nothing until `WORKBENCH_TRACKING_URL` names a collector on that computer. No build sets it. The address must be https, or http on the computer itself.

- `Metrics` in `apps/desktop/src/application/metrics.ts` records events. `HttpTracking` in `apps/desktop/src/infrastructure/tracking.ts` posts each one as JSON and expects status 202.
- **What an event holds** — `metricSchema` in `packages/contracts/src/metrics.ts` is the complete list: a kind, a time, a setup stage and SHA-256 pseudonyms. It has no field for text, so a prompt, title, address or account name can't get in.
- **Failure** — The member never waits for the collector or hears of it. Up to 200 events wait in memory until the next event is sent or Workbench closes.
- **Repeats** — A repeat has the same `eventId`. The collector may keep both, because the report counts each once.
- **Member** — `memberKey` is the SHA-256 of `mentat:<account>`, with the product's own name and the account's `sub` in its sign-in realm. The product's agent server sees the same `sub`, so its usage can be joined without names.
- **Active** — Once a week for each account, while an agent runs. It counts the accounts signed in on the product sites, and the account of the agent's own access once a product answered it through the [session tools](#session-tools). Typing in the terminal and deciding about a delete count as work. A site that came back to its sign-in page counts nobody.
- **Saved and shown** — `RevealChange` calls the `WriteMeasures` port with the receipt's `runId` and `operationId`. The run is the agent's session. A change is saved as soon as its product confirmed it, and shown only after its own record was outlined in front of the member, by itself or after a press on the result. A record that was only shown isn't a change. An approved delete gets no receipt and counts as neither, because nothing is left to show.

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
        A->>B: Read in the selected account and project
        B->>P: Pass on with the agent's own grant
        P-->>B: Authorized records or access gap
        B-->>A: Answer under its product and project
    end
    A-->>M: Report sources and missing access
    opt Member requests a change
        A->>B: Submit scoped edit with approval where required
        B->>P: Pass on once
        P-->>A: Saved record and focus address, through the page tools
        B->>H: Validate the record's address and select its tab
        H->>V: Navigate under the correct realm
        V-->>B: Current document and matching data-entity
        B->>V: Scroll and outline the unique record
        B-->>M: Receipt in the console, with the line or the reason
    end
```

- Validate the origin, route and focus identity before switching views. Recheck the destination after redirects. Wait for the product to materialize the intended record, including virtualized rows.
- If the write succeeded but the target is missing, ambiguous or stale, report the saved change and offer the validated link. Never replay a write to fix a reveal failure or highlight a nearby record.
- Measure saved interactive runs and successful reveals separately. Count a reveal only when the intended identity is visible. Use the [delivery plan](../../product/delivery-plan.md) for positive and denied-access scenarios.

### Run one scheduled occurrence

- The member enables the helper, selects a routine and confirms the device, account, agent, time zone, permissions, costs and destination. Repair preserves choices and always returns to confirmation for new assignments.

```mermaid
sequenceDiagram
    actor M as Member
    participant D as Desktop
    participant H as Helper
    participant P as Product authority
    participant X as Other device or plugin
    participant W as Isolated agent
    M->>D: Confirm a ready assignment
    D->>P: Commit assignment after device registration
    H->>P: Read current assignment, grants and instructions
    par Competing requests
        H->>P: Claim product occurrence
    and
        X->>P: Claim same occurrence
    end
    alt Helper owns the authorized start
        P-->>H: One durable run identity and authority
        H->>W: Launch only the confirmed job
        W->>P: Checkpoint, wait for review or report
        P-->>H: Recorded outcome and report link
    else Already taken, complete or revoked
        P-->>H: Existing state or denial
        H-->>D: Show status without launching
    end
```

- The product identifies an occurrence by the routine’s stable schedule identity and intended instant. Preserve the identity through transfer, restarts, daylight-saving changes and delayed retries. Deliberate manual requests have separate identities.
- Before a start, atomically verify assignment, authorization and occurrence ownership in the product. Persist the start against that occurrence. Reject stale owners and late claims even after completion.
- A claim alone cannot prove that a process launched. After an uncertain launch, reconcile the recorded run and worker status. Never launch a second fresh job on timeout. Resume saved work only through product-authorized recovery.
- Change assignment only after the new executor is ready and the member confirms. Preserve history, instructions and time zone. If handoff fails, retain the previous assignment. Verify plugin participation before enabling transfer.
- Pause, disable, sign-out, removal and revoked access prevent new starts. If asleep or offline, show the missed time and cause on return. Offer at most one catch-up per routine. Never drain a queue automatically.
- Product approvals suspend unattended work. Use the normal inbox or report for progress, partial results and recovery instructions. A connection to Treg alone grants no spending authority.

### Mentat scanner exception

- [MEN-18](https://fuseki.dev/dashboard/items/MEN-18) owns the shared world scan. Keep management controls, tool discovery and API access restricted to platform administrators. Recheck before every start. Members and their agents read published results only.
- Default to the current session without a listener. Explicit dashboard or agent handoff targets an enrolled desktop or the existing dedicated listener. Display queued, started and reported states separately.
- Fetch the live operation and ordered procedures from Mentat MCP. Share the existing exclusive claim, checkpoints, stop action, retry policy, limits and final or partial reports. A desktop schedule cannot bypass the scanner claim.
- Isolate public research from tenant context, project credentials and ordinary BI jobs. Keep metered scanner readers exclusive to the existing dedicated service. Never package private listener tooling or privileged credentials.

## Tech Stack

| Area | Planned choice | Version policy |
| --- | --- | --- |
| Workspace | pnpm 9, TypeScript 6, Node 24 | Exact versions in each `package.json` and the lockfile. TypeScript 7 waits for typescript-eslint |
| Desktop | Electron 45, React 19 and Vite 8 | Change together after the native smoke test |
| Terminal | xterm.js and node-pty | Rebuild and verify native binaries per Electron ABI, platform and architecture |
| Integration | Product MCP, local MCP and embedded CDP | Test supported agent profiles and the bundled Chromium version |
| Verification | Vitest 5 and Playwright 1.66 | Pinned |

## Key System Wide Architectural Decisions

- No separate decision records exist yet. The approved design uses Clean Architecture with constructor injection for application services and functional React views.
- One signed distribution updates the desktop and helper together. Check protocol compatibility before accepting new jobs. Preserve active work through coordinated shutdown or recovery.
- On removal, unregister only Workbench startup and helper resources. Leave independently installed agents, profiles, credentials and plugin schedules intact.
- Build releases on tags. Verify Windows signing, macOS signing and notarization, Linux packaging, publisher terms, integrity, browser redirects and restricted-device recovery on supported targets.
- Release depends on real product contracts for authorization, focused navigation and durable claims. Track missing pieces in the owning project and link to KWB before declaring a flow complete.
