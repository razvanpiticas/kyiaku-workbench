# Workbench delivery plan

**The MVP covers areas 1–4.** Let one terminal agent drive the signed-in sites, read across authorized projects and show the records it changes. Then let the member choose which routines their computer runs. Frame comments follow when the Benevox editor is ready.

## Live backlog

| Original | Workbench | Scope | Criteria retained |
| --- | --- | --- | --- |
| KYI-14 | [KWB-1](https://fuseki.dev/dashboard/items/KWB-1) | Epic spanning both releases | 10 |
| KYI-15 | [KWB-2](https://fuseki.dev/dashboard/items/KWB-2) | MVP areas 1–3 | 8 |
| KYI-17 | [KWB-3](https://fuseki.dev/dashboard/items/KWB-3) | MVP area 4, including the scanner | 10 |
| KYI-16 | [KWB-4](https://fuseki.dev/dashboard/items/KWB-4) | Post-MVP, pending editor support | Goal only |

The KWB descriptions incorporate the product owner’s revised MVP boundary and cross-project reading requirement. Keep the 28 original checks below as the baseline. The KWB-1 frame comment criterion applies when closing the full epic.

## What to plan first

| Area | Member demonstration | Source criteria |
| --- | --- | --- |
| 1. Desktop workspace and agents | Launch a real shell, choose Claude Code or Codex and find all three product tabs, gray where nobody is signed in. Repeat after restart and loss of membership. | KYI-14 §1–2, KYI-15 §6 |
| 2. Guided installation and tool management | Start on a clean computer, verify one agent, defer optional tools, repair a blocked install and enable the helper without transferring a schedule. Repeat on a configured computer and preserve working profiles. | KYI-14 §6–7, KYI-15 §1–5, §7–8 |
| 3. Interactive page navigation | After changing the beachhead Customer Segment, show the exact saved row. Check both agents, deletes and denial of tab control to unrelated sessions and the helper. | KYI-14 §3–4, KYI-15 §6, §8 |
| 4. Routine execution and device management | Move a routine between plugin and desktop, compete for the same occurrence, reconnect after sleep and follow the report. Separately verify scanner authority, stop and recovery. | KYI-14 §7–10, KYI-17 §1–10 |
| 5. Benevox frame comments | When the editor is available, deliver a pinned element, frame and message to the intended agent through a supported channel or text fallback. | KYI-14 §5, KYI-16 goal |

The numbers refer to the order in each source, checked on 18 December 2026 through Fuseki `get_work_item`. Test the helper lifecycle in KWB-2 and verify actual assignment and execution in KWB-3 before releasing the MVP.

### Cross-project demonstration for KWB-2

Ask one agent in the terminal to compare Mentat customer research with two accessible Fuseki projects, then open a corresponding Benevox item. Repeat with Claude Code and Codex. The agent should name the product and project behind each result, use the right account and bring the correct page into view. Change a record and follow the focus address back to it.

Repeat without a sign-in to one product, with another account chosen on its site, one inaccessible project and two records with the same display name. Check that the session reports the gap, reveals no inaccessible content, names every switch of the account and never substitutes a similarly named record. Verify that a member with only one product can still work. These are story-planning scenarios for the clarified scope, separate from the source register.

## Dependencies to resolve with the owners

| Owner | Contract to verify before implementation |
| --- | --- |
| Workbench | Package and sign each platform build, rebuild node-pty per target, exercise self-update and removal. Run release builds on tags. Verify Windows signing, Apple Developer access, Linux packaging, provider terms and managed-device recovery. |
| Mentat, Fuseki and Benevox | Verify realm redirects, membership, focus addresses, stable `data-entity` identities and fresh row visibility. Each product owns permissions, instructions, assignment, durable occurrence claims and reports across plugin and desktop execution. Track missing contracts in the owning project and link the work. |
| Mentat | Keep [MEN-18](https://fuseki.dev/dashboard/items/MEN-18) as the scanner integration reference. Fetch the live operation and ordered procedures for each run. Keep public research separate from tenant data. Preserve service-only metered readers, with no extension to desktop execution. |
| Benevox | Confirm that the editor can supply the frame, element and message before detailing the delivery feature. Decide how to identify the intended session and handle an unavailable agent during feature planning. |
| Kyiaku | The proposed website and download pages belong in KYI. Pricing and page addresses remain undecided. |

A future product needs its own integration decision. The initial scope stays with Mentat, Fuseki and Benevox.

## Established boundaries for architecture planning

### A first useful session

The signed Electron application hosts the member’s shell through xterm.js and node-pty on the left, in one tab for each session. The right side retains a separate session for each of the `mentat`, `fuseki` and `benevox` realms. Open the system browser when an identity provider requires it. Recheck product access after restart. A member can use just one product.

**Set up your workspace** and **Settings → Agents and tools** show the same live checks for the selected computer and agent. Detect executables in the actual shell environment. The example below is a test case for a partially configured computer.

| Tool | Observed state | Primary action |
| --- | --- | --- |
| Claude Code | Installed, signed out | Sign in |
| Codex | Missing | Install |
| last30days | Missing | Install |
| Treg | Disconnected | Connect |
| Background routines | Installed, off | Enable |

Show publisher, source, prerequisites and requested system changes before consent. Verify the unmodified installation and version. Keep the provider’s sign-in and the product’s independent. The agent’s tools use the product sign-in of the website. Use provider credential storage and keep secrets out of prompts, logs and installer arguments. Verify each connection with read-only checks. A failed optional connection leaves the workspace usable.

Check last30days for the selected profile, including runtime and existing copies. Report general research readiness and scanner compatibility separately. Treg uses hosted MCP with an optional CLI. Show costs and limits before use. Setup cannot authorize spending, issue a paid query or run a routine or scan.

### Show a saved change

1. A member launches Claude Code or Codex inside Workbench. Only that interactive session gets the local page tools.
2. The product applies the write under its own permissions. The interactive agent’s own permission questions cover deletion. It can’t publish.
3. The agent calls `show(webUrl)` with a focus address. Workbench selects the product tab, opens the page, finds the stable `data-entity` identity, scrolls and outlines the record.
4. The member checks the saved row in the product. Repeat for Mentat segments, Fuseki items and Benevox content.

Local MCP uses the embedded page’s Chrome DevTools Protocol for current-view inspection, screenshots, navigation, clicks, typing, key presses, scrolling, outlines and an agent’s highlights, underlines and outlines of any part of a page, one step or several in a call. External sessions and background workers receive no page controls.

### Hand off one scheduled occurrence

1. **Enable** verifies the installed helper and opens the picker. Keep existing assignments. Login startup is opt-in. The member can stop the helper and still use the app.
2. **Run automatically on this computer** shows the local agent and account, device, time zone, schedule, tools, grants, cost exposure and report destination. **Finish setup** returns to the exact missing requirement and restores the member’s choices. Repair never confirms a schedule.
3. The product coordinates one claim for the scheduled occurrence across devices, plugin schedules and retries. A completed occurrence still excludes late starters. A deliberate manual run is distinct. A lock on a single machine cannot meet this requirement.
4. The enabled helper checks eligibility and live product instructions, obtains the claim, then launches an isolated agent. Send progress and results through the product APIs. Stop for human approval when required. Report missed work with a reason and offer at most one catch-up per routine.
5. Show **Run now**, **Pause**, **Resume** and **Move here**. A confirmed transfer keeps instructions, time zone and history. If the transfer fails, keep the old assignment working.

### Keep the scanner separate

Only Mentat platform administrators can view controls, enroll a device, request work, stop it or manage schedules. Enforce this in UI, tool discovery and APIs, rechecking access before a start. Members and their agents retain read-only access to published results.

Use the current authorized chat session by default. Allow explicit handoff to an enrolled desktop or the existing dedicated listener. Preserve dashboard requests and distinguish queued, started and reported states. All paths share Mentat’s exclusive claim, checkpoints, stop action, recovery, limits and final or partial reports. Never ship listener credentials or private scanner tooling.

The Mentat checkout documents the session choice in `.claude/skills/mentat-scanner/SKILL.md`, listener behavior in `src/machines/world-scan/README.md` and recovery in `.docs/wiki/subsystems/world-scan/guides/operate-the-listener.md`. The historical operation document and the MEN-18 implementation prompt stay in Mentat.

## Source acceptance register

These are the original criteria, preserved in source order. Use the live KWB items above for subsequent planning.

### [KYI-14](https://fuseki.dev/dashboard/items/KYI-14) · Members work with their agent and their product in one window, and see every change the agent makes where it happened

1. A member installs the app on Windows, macOS or Linux with no security warning, and it updates itself.
2. After one sign-in per product, the member sees a tab for each product they belong to, and stays signed in after a restart.
3. A Claude Code or Codex session started in the app reads the product page on screen, navigates, clicks and types in it. Its own permission questions cover changes and deletes.
4. After an agent run changes a Mentat row, such as the beachhead Customer Segment, the Mentat tab opens it, scrolls to it and outlines it, without the member clicking.
5. In Benevox's video editor, a member pins a message to an element on a frame, and the agent session gets the message, the element and the frame.
6. On a clean machine the member can install and verify Claude Code or Codex from the app. Existing installations are reused. Optional last30days and Treg setup can be completed, skipped or repaired independently.
7. The desktop installer supplies one per-user helper on each supported OS. The member can see and control its status and choose automatic routines without separate service setup.
8. Closing the window leaves opted-in work available. The member can see where a routine runs, pause it, move it and review its result or the reason it was missed. One scheduled occurrence cannot start twice.
9. Without installing the app, members can still run work in chat and use their existing plugin schedules. The same product permissions and reports apply on both paths.
10. Only platform administrators can operate the world scanner. Chat works without a listener. An enrolled device and the dedicated listener coordinate through the same scan state, with no duplicate scan or exposure of administrative tools to members.

### [KYI-15](https://fuseki.dev/dashboard/items/KYI-15) · One window for the agent and the product

1. On a clean supported Windows, macOS or Linux machine, a member can install the app and choose either agent. Setup handles prerequisites, launches the publisher’s installer and sign-in, verifies the result and opens the first session without requiring manual terminal commands on the supported path.
2. With Claude Code installed but signed out, Codex and last30days missing, Treg disconnected and the helper installed but off, the checklist shows the five statuses and actions above. Completing or cancelling an action refreshes that row. Reopening Settings reflects changes made outside the app.
3. A member can continue with one connected agent and skip every optional tool, or choose **Set up later** and return without losing progress. Enabling background support opens the routine picker with no newly selected routines and starts no work.
4. With one or both agents present, setup detects them, respects the chosen profile and leaves working configuration and unrelated tools intact. Skipping setup and returning later works. A cancelled, blocked or failed installation reports the cause and supports recovery.
5. A member can install and verify last30days for the selected agent, connect and verify Treg through MCP without installing its CLI, and skip or disconnect either tool. Repeating setup creates no duplicates, incurs no paid calls and grants no automatic spending authority.
6. After a restart, all three tabs are there, and each signed-in product shows only what is available to that member. Both interactive agents can inspect and navigate a page, click, type and call `show(webUrl)` to highlight a changed Mentat row. Deletes follow the agent’s own permission questions. Nothing can be published.
7. The same installer supplies the helper on all three platforms. Opt-in, login startup, closing the window, stopping the helper, restarting, upgrading and uninstalling give the expected visible status. Installation alone never takes over a schedule or starts an agent job.
8. The helper cannot drive interactive product tabs. Removing the app cleans up its own startup registration and leaves independent agent installations, credentials and plugin schedules intact.

### [KYI-16](https://fuseki.dev/dashboard/items/KYI-16) · Comments on frame elements in Benevox reach the agent

No separate acceptance criteria yet. The goal is to deliver the message, element and frame. Measure pinned comments per Benevox editing session. Detailed planning depends on the editor.

### [KYI-17](https://fuseki.dev/dashboard/items/KYI-17) · Choose which routines run automatically on this computer

1. On Windows, macOS and Linux, a member who completed desktop setup can enable a routine and close the window. The selected agent runs at the scheduled time with no extra service install, task setup or open chat.
2. The switch shows ready only after the device confirms registration and access. A missing tool, revoked grant or failed check shows the reason and a repair action. No other device or account starts work automatically.
3. Enabling the helper alone starts no routine. For a routine with a missing requirement, **Finish setup** opens the correct tool and returns to the original routine, device, agent and schedule. Cancelling leaves the previous schedule unchanged. Successful repair still requires confirmation before a new schedule starts.
4. Manual runs and existing plugin schedules work without the desktop app. A member can transfer a schedule in either direction without losing its instructions, time zone or history. A failed transfer preserves the previous working schedule.
5. Two devices, a plugin and a retry competing for the same scheduled occurrence produce one recorded run. Repeat this across a clock change, a restart and a delayed retry. A deliberate manual run stays distinct.
6. Pause, disable, sign-out and removal prevent further starts on that device. An offline device shows its last contact and missed work. Reconnecting offers at most one catch-up per routine, with no automatic backlog of runs.
7. Heartbeat, Nightly distiller, Nightly linker, a custom Business Intelligence routine, a Fuseki project routine and a Benevox channel routine each use the correct instructions, permissions and report destination. An action requiring approval stops for review.
8. A member sees the running device, progress, outcome and report link. A failed or interrupted run explains what was saved and how to continue. Paid tools stay off unless the user has authorized them within the product’s limits.
9. A regular member retains published world reads only. The UI, MCP tool list and APIs restrict scanner controls to platform administrators. A revoked administrator loses access before more work starts.
10. An authorized administrator can run the scanner in chat without a listener or request one on an enrolled device. A queued request is distinct from a running scan. A competing listener cannot start a second scan. Stop and recovery produce the expected report from the same saved work.
