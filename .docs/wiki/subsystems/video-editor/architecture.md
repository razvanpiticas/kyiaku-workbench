# Video editor

The desktop process behind Benevox's editor starts at `apps/desktop/src/composition/editor.ts:openEditor`. This page covers its motion-video paths.

## System Context

| Relationship | Counterpart | Pattern | What flows |
| --- | --- | --- | --- |
| Inbound | Signed-in Benevox main frame | Checked editor link | File ids, render orders, private ports and status |
| Inbound | Agent in a console tab | Session MCP | Local paths, run-bound edits, inspections and exports |
| Outbound | Studio as the current member | Product requests | Project details, source text, folder metadata and transcript progress |
| Outbound | Local engine | Utility process and workers | Media jobs, bytes, analysis and encoded parts |
| Outbound | Signed tool releases | HTTPS on approval | Executables and model weights |

## Architectural Pattern

- `apps/desktop/src/application/editor/` owns the rules and declares its ports. The adapters in `infrastructure/editor/` supply Electron, storage and product access.
- `packages/contracts/src/` checks messages at the boundary. `packages/video-engine/src/` owns the job types and works without the desktop UI.

## L3 Internal Components

```mermaid
flowchart TD
    Agent[Session MCP] --> Tools[AgentTools]
    Product[Benevox main frame] --> Desk[EditorLinkDesk]
    Tools --> Folder[SceneFolder]
    Folder --> Member[MemberScenes]
    Member --> Studio[Studio]
    Folder --> Files[(Private media)]
    Desk --> Windows[SceneWindows]
    Windows --> Hidden[Sandboxed scene]
    Windows --> Files
    Windows --> Code[(Code cache)]
    Code --> Member
    Desk --> Jobs[Exports and MadeSounds]
    Desk --> Person[PersonCutting]
    Tools --> Person
    Tools --> Sight[AgentSight]
    Sight --> Product
    Sight --> Engine[Video engine]
    Jobs --> Engine
    Person --> Isolated[Per-job engine]
    Jobs --> Parts[(SQLite and part files)]
    Engine --> Output[(Finished files)]
```

### Component Responsibilities

| Component | Responsibility | Detail |
| --- | --- | --- |
| Scene folder, windows and agent inspection | Resolve a project's names without exposing the disk, execute a scene, return pictures and reports | [Scenes](systems/scenes.md) |
| Audio preparation, playback and export | Convert, mix, cache, schedule, join and check files | [Sound and exports](systems/sound-and-exports.md) |
| Optional model installation and inference | Keep approvals, source bytes and resulting cut-outs local | [Person cut-outs](systems/person-cutting.md) |

## Key Internal Flows

### A scene becomes a local file

```mermaid
sequenceDiagram
    participant A as Agent
    participant W as Workbench
    participant S as Studio
    participant D as Local disk
    participant P as Benevox page
    participant E as Video engine
    A->>W: Put project folder during active run
    W->>D: Keep private media
    W->>S: Send missing text and register folder
    S-->>W: Project file ids
    W-->>A: Paths, fingerprints and refusals
    P->>W: Open scene by project and path map
    W->>D: Read media and cached text
    W-->>P: Port and missing paths
    P->>W: Order export and supply drawn stretches
    W->>E: Make sound and picture parts
    E->>D: Write and check the file
    E-->>W: Completion or failed part
    W-->>P: Export status
```

## Dependency Inventory

| Direction | Contract | Failure handling |
| --- | --- | --- |
| Inbound from the page | `packages/contracts/src/editor.ts`, `apps/desktop/src/presentation/editor-link.ts:EditorLinkDesk` | Wrong frame, origin or account cannot operate the editor. An unknown operation returns `Unsupported` |
| Inbound from an agent | `packages/contracts/src/video-actions.ts:videoInputSchema` | Missing pages, closed projects and stopped runs have separate answers |
| Outbound to Studio | `apps/desktop/src/infrastructure/editor/member-scenes.ts:MemberScenes` | Folder validation reaches the caller. A changed sign-in invalidates the member's work |
| Outbound to the engine | `packages/video-engine/src/jobs.ts:ENGINE_JOBS` | Status travels with the job. Cancellation reaches its process |
| Outbound to model storage | `packaging/person-tools/list.ts:readPersonTools` | A mismatched signature, platform or version prevents installation |

## Data Ownership

| Local store under `video/` | Contents | Owner |
| --- | --- | --- |
| `scene-files.json`, `made/`, `scene-code/` | File references, private bytes and a scoped text cache | [Scenes](systems/scenes.md) |
| `sight/` | Inspection PNGs without an explicit destination | [Scenes](systems/scenes.md) |
| `cache/`, `parts/` | Decoded sound, analysis, reusable parts and their index | [Sound and exports](systems/sound-and-exports.md) |
| `exports.json`, `other-exports.json`, `stopped-exports.json` | Export history and work that can continue | [Sound and exports](systems/sound-and-exports.md) |
| `person/` | Optional clip tools and photograph model | [Person cut-outs](systems/person-cutting.md) |

Studio owns the project, edit history and shared code. The member owns the original media and finished destinations.

### Entity Relationship Overview

```mermaid
erDiagram
    parts ||--o{ uses : referenced
    parts ||--o{ made_of : supplies
    exports ||--o{ made_of : contains
    kept
    not_copied
    copied_right
```

| SQLite tables | Owning system |
| --- | --- |
| `parts`, `uses`, `exports`, `made_of`, `kept`, `not_copied`, `copied_right` | [Reusable parts and copy decisions](systems/sound-and-exports.md#database) |

## Subsystem Architectural Decisions

- [Scene files have a private origin](decisions/ADR-001-scenes-have-a-private-origin.md) in addition to the [checked page link](../../system-wide/decisions/ADR-002-benevox-pages-reach-this-computer-through-one-checked-link.md).
- [The page draws and the engine makes the file](../../system-wide/decisions/ADR-003-the-page-draws-a-film-and-an-engine-beside-workbench-makes-the-file.md).
- See [the editor structure](structure.md) for entry points and extension locations.
