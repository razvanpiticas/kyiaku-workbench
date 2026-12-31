# Scene files, windows and inspection

## Overview

An agent gives a project a folder. Workbench keeps the private files on this computer and sends the source text to Studio. A signed-in Benevox page can open a scene from that folder and inspect a film without gaining access to arbitrary paths.

## File Tree

```
apps/desktop/src/
|-- application/editor/
|   |-- scene-folder.ts        # Register one folder change
|   |-- scene-files.ts         # Source graph, byte budget and facts
|   |-- scene-windows.ts       # Opening, visibility and reclamation
|   |-- local-files.ts         # Local ids and project ownership
|   |-- agent-tools.ts         # Run, project and page checks
|   |-- agent-files.ts         # Resolve and list local files
|   `-- agent-sight.ts         # Dispatch and collect inspections
|-- infrastructure/editor/
|   |-- member-scenes.ts       # Studio requests with member identity
|   |-- made-files.ts          # Private copies by fingerprint
|   |-- file-list-store.ts     # Local file metadata
|   |-- scene-code-store.ts    # Checked source cache
|   |-- scene-copies.ts        # Write requested files without replacement
|   |-- closed-window.ts       # Sandboxed sessions
|   |-- scene-window.ts        # Response for an allowed path
|   |-- scene-place.ts         # Running script location
|   `-- sight-files.ts         # Exclusive PNG destinations and thumbnails
`-- presentation/
    |-- editor-link.ts         # Page identity and capability checks
    |-- bridge.ts              # Session tools
    `-- video-progress.ts      # Progress when the caller supplied a token
packages/
|-- contracts/src/
|   |-- video-actions.ts       # Tool names and inputs
|   |-- editor-scenes.ts       # Folder paths and window operations
|   `-- editor-sight.ts        # Remote drawing questions and replies
`-- video-engine/src/
    |-- read-picture.ts        # Decoded dimensions after orientation
    |-- comparison-frames.ts   # Presentation timestamps and frames
    |-- compare.ts             # Colour and structural differences
    |-- comparison-strip.ts    # Joined PNG
    `-- hear-file-job.ts       # Sound report
```

## System Boundary

```mermaid
flowchart LR
    Agent[Session agent] --> Tools
    Page[Benevox page] --> Link
    subgraph Desktop
        Tools --> Folder
        Tools --> Sight
        Link --> Windows
        Folder --> Media[(Private media)]
        Windows --> Media
        Windows --> Cache[(Text cache)]
        Sight --> Pictures[(Local PNGs)]
    end
    Folder --> Studio[Studio]
    Cache --> Studio
    Windows --> Scene[Sandbox]
    Scene <-->|Private port| Page
    Sight --> Page
```

## Domain Model

```mermaid
classDiagram
    SceneFolder --> FolderService
    FolderService <|.. MemberScenes
    SceneFolder --> MadeFilePlace
    MadeFilePlace <|.. MadeFiles
    SceneFolder --> LocalFiles
    LocalFiles "1" o-- "0..*" LocalFile
    SceneWindows "1" *-- "0..*" Opening
    Opening "1" o-- "0..1" SceneWindow
    SceneWindows --> SceneHost
    SceneHost <|.. SceneScreens
    SceneWindows --> SceneFileAccess
    SceneFileAccess <|.. SceneCodeStore
    AgentSight "1" *-- "0..*" Asked
    AgentSight --> SightFiles
    SightFiles <|.. LocalSightFiles
```

## Entry Points

- `put_scene_files` requires the calling tab's active project run. `apps/desktop/src/application/editor/scene-folder.ts:SceneFolder.put` validates and registers the folder.
- `get_scene_files` and `list_video_files` can read a closed project. `apps/desktop/src/infrastructure/editor/scene-copies.ts:SceneCopies` refuses replacements and linked parent folders.
- `scenes.open` belongs to the requesting page. `apps/desktop/src/application/editor/scene-windows.ts:SceneWindows.open` resolves a map of code hashes or local file ids.
- `apps/desktop/src/application/editor/agent-sight.ts:AgentSight.inspect` dispatches `see_video`, `check_video`, `compare_pictures` and `hear_video`. A project can be drawn on any signed-in Benevox page. Two local comparison inputs or one local audio file need no page.

## Data Flow and Sequence Diagrams

### Put a folder and open it

```mermaid
sequenceDiagram
    participant A as Agent
    participant F as SceneFolder
    participant D as Local disk
    participant S as Studio
    participant P as Page
    participant W as SceneWindows
    A->>F: Project, run and source paths
    F->>F: Check paths, dependencies and bytes
    F->>D: Keep inspected private files
    F->>S: Ask which code hashes are missing
    S-->>F: Missing hashes
    F->>S: Send missing text
    F->>D: Register ownership before notifying the page
    F->>S: Commit paths and file facts
    S-->>F: Project file ids
    F-->>A: Files, refusals and voice progress
    P->>W: Window id, project and file map
    W->>D: Look up local ids and checked text
    opt Missing cached text
        W->>S: Read as current project member
        S-->>W: Text
        W->>D: Verify and cache
    end
    W-->>P: Port and missing paths
```

## Components and Key Behaviors

| Component | Behavior |
| --- | --- |
| `apps/desktop/src/application/editor/scene-files.ts:checkPages` | Count each reachable text once per page, including cyclic references. Reject an oversized page before code upload |
| `apps/desktop/src/infrastructure/editor/made-files.ts:MadeFiles` | By default HTML, CSS, JS, JSON, SVG and GLSL are source. `keepHere` keeps selected libraries or data local. Other assets remain on disk |
| `packages/video-engine/src/read-picture.ts:readPicture` | Decode a frame to determine displayed width and height. Animated WebP carries a canvas size separate from its first rectangle |
| `apps/desktop/src/infrastructure/editor/member-scenes.ts:MemberScenes` | Upload only missing text, with at most four requests in flight. `asVoice` marks sound files for automatic language detection on track zero |
| `apps/desktop/src/infrastructure/editor/closed-window.ts:ClosedSessions` | Reuse in-memory sessions with a fresh origin for each opening. No product credentials, Node, navigation, new windows or network access |
| `apps/desktop/src/infrastructure/editor/scene-window.ts:SceneScreens.open` | Answer only mapped paths, including byte ranges. Absolute disk paths stay in Workbench |
| `apps/desktop/src/application/editor/scene-windows.ts:SceneWindows.asked` | Return the distinct project names requested in that window. The protocol records requests even when Chromium omits an image from its performance entries |
| `apps/desktop/src/infrastructure/editor/scene-place.ts:inspectScene` | Prepare the debugger before the page receives its port. `scenes.where` can locate a running script and line even during a loop |
| `packages/video-engine/src/comparison-frames.ts:comparisonFrames` | Choose the visible frame by timestamp at or before each request. Preserve order and repeats. Each video side is decoded in a single batch |
| `packages/video-engine/src/compare.ts:difference` | Compare at the first side's dimensions. Report mean and maximum change, brightness SSIM and connected changed regions. The third panel amplifies the difference fourfold |

## State Management

- `apps/desktop/src/infrastructure/editor/file-list-store.ts:sceneFile` stores local identity, file facts and optional owning projects in `video/scene-files.json`. Fingerprints, local ids and Studio file ids have separate roles.
- `video/made/` holds private copies. Copies of projects share them. Deleting the last owner releases a file. Removing a name from a folder leaves bytes available for undo.
- `apps/desktop/src/infrastructure/editor/scene-code-store.ts:SceneCodeStore.read` scopes the cache to the account and project. A SHA-256 mismatch prevents use. Unused source is eligible for removal after 90 days.
- `SceneWindows.seen` orders the idle windows. `scenes.ended` reports the cause, free bytes and whether the window was visible when reclaimed. Leaving a page closes its windows.
- `scenes.asked` takes the same window id as `scenes.where`. Each call returns all names in first request order across frames and reloads. A request for a missing file counts only if the page supplied its name when opening the window. This lets a restored file invalidate a cached trial. Calls from another page or after close return an empty array. A new opening starts empty, including when it reuses an id or session.
- `AgentSight` tracks work by request id. The page posts PNGs by index. The local caller can name an output directory. Reports include up to ten thumbnails. `apps/desktop/src/infrastructure/editor/sight-files.ts:LocalSightFiles.temporary` holds only the drawn inputs to a comparison. Workbench closes interrupted uploads before deleting that request's directory. The caller keeps the finished comparison pictures.

### Local file data

`apps/desktop/src/infrastructure/editor/file-list-store.ts:FileListStore.write` partitions the combined file list across three JSON files. A use in `scene-files.json` can point to an existing recording or picture in the older files. The keys below describe the logical links that `FileListStore` uses in memory. A project's id refers to Studio.

```mermaid
erDiagram
    LocalFile ||--o{ FileUse : records
    LocalFile {
        uuid id PK
        string name
        string path
        number changedAtMs
        string kind
        object facts
        uuid[] madeFor "optional project ids"
    }
    FileUse {
        uuid id PK,FK
        string for PK
        number atMs
    }
```

## Error Propagation

- Invalid media is reported per file. A folder refusal reaches the agent with the affected paths. A request with an uncertain commit leaves its media in place.
- An open project can report transcript progress for up to 90 seconds. A closed project starts writing words on its next opening.
- Missing scene files travel in the open reply. A renderer crash or memory reclamation ends that window. A replacement gets its own port.
- `apps/desktop/src/infrastructure/editor/closed-window.ts:ClosedSessions` destroys the scene or program window on Windows, which also ends a renderer caught in a loop. Asking Electron to crash that renderer first can block the main process for several seconds. Other operating systems keep the explicit renderer shutdown before the window is destroyed. Workbench clears storage before it reuses a session.
- The tool caller can cancel inspection. A video tool sends elapsed seconds every 15 seconds only when the caller supplied an MCP progress token.

## Constants and Enums

- `packages/contracts/src/editor-scenes.ts:MOST_CODE_BYTES` limits source to 16 MiB per page. `scenePathSchema` checks project-relative paths.
- `apps/desktop/src/application/editor/scene-windows.ts:ALWAYS` allows two windows. Additional openings need more than one eighth of RAM free. Below one sixteenth the oldest idle window goes first. A visible one goes only if it holds more than half of Workbench's working set.
- `packages/video-engine/src/compare.ts:TILE` sets a 32-pixel square. `CHANGED` sets the threshold at eight channel levels.

## Related Systems

- [Private scene origins](../decisions/ADR-001-scenes-have-a-private-origin.md) explain the boundary.
- [Sound and exports](sound-and-exports.md) use the local file identities. [Person cut-outs](person-cutting.md) add private files to the same folder.
