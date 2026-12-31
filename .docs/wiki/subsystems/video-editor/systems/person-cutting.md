# Person cut-outs

## Overview

A founder or an agent can turn a photograph or a clip into an image with transparency. The founder approves any missing downloads. Workbench keeps the input and its sound intact and adds the result as a new project file.

## File Tree

```
apps/desktop/src/
|-- application/editor/
|   |-- person-tools.ts          # Coordinate both downloads
|   |-- person-cutting.ts        # Queue, approval and progress
|   `-- scene-folder.ts          # Own and register the result
|-- infrastructure/editor/
|   |-- signed-person-tools.ts   # Verify offers and fetch the model
|   |-- signed-video-tools.ts    # Versioned install and cleanup
|   |-- person-place.ts          # Source and working files
|   `-- engine-process.ts        # Stop and replace a native worker
`-- renderer/person-tools-row.tsx # Local storage and removal
packages/
|-- contracts/src/
|   |-- editor-person.ts         # Page questions and progress
|   `-- person-download.ts       # Signed download fields
`-- video-engine/src/
    |-- person.ts                # Decode, infer and encode
    |-- read-pam.ts              # Read oriented frames
    |-- person-models.ts         # Runtime selection and inference
    `-- cut-out.ts               # Temporal stability and colour at edges
packaging/person-tools/
|-- sources.ts                   # Pinned packages and weights
|-- build.ts                     # Per-platform archive and shared photo model
|-- built.ts                     # Locate unsigned lists during packaging
|-- list.ts                      # Sign and verify each role
|-- licenses/                    # Notices distributed with the tools
|-- version.json                 # Release number
`-- find-release.sh              # Check for an existing version
```

## System Boundary

```mermaid
flowchart TB
    Founder[Founder] --> Link[Editor page]
    Agent[Active agent run] --> Cut
    Link --> Cut
    Link -->|Approval| Installer
    subgraph Computer
        Installer[PersonTools] --> Models[(Installed files)]
        Cut[PersonCutting] --> Worker[Isolated engine]
        Worker --> Models
        Worker --> Media[(Local files)]
        Media --> Folder[SceneFolder]
    end
    Installer --> Release[Signed release]
    Folder -->|File facts| Studio[Studio]
```

## Domain Model

```mermaid
classDiagram
    PersonCutting "1" *-- "0..*" Job
    Job "1" *-- "1" PersonProgress
    PersonCutting --> PersonPlace
    PersonPlace <|.. PersonFiles
    PersonCutting --> PersonTools
    PersonTools "1" *-- "2" VideoTools
    PersonTools --> ModelFiles
    PersonModels --> Matte
    Canvas <|-- Matte
```

## Entry Points

- `apps/desktop/src/application/editor/person-cutting.ts:PersonCutting.begin` takes a local id from `person.cutOut`. Both cutting for the founder and `person.install` require a verified press.
- `PersonCutting.agent` takes a project file id, fingerprint or absolute local path through `cut_out_person`. A repeated request for the same work returns its progress.
- `PersonCutting.stop` handles refusal at the download prompt, active installation and running work.

## Data Flow and Sequence Diagrams

### An agent needs a photograph model

```mermaid
sequenceDiagram
    participant A as Agent
    participant C as PersonCutting
    participant P as Page
    participant T as PersonTools
    participant D as Local disk
    participant W as Isolated worker
    participant S as Studio
    A->>C: Cut out a photograph
    C-->>A: NeedsDownload
    C-->>P: Job, file name and required bytes
    P->>T: Founder approves installation
    T->>D: Verify and install runtime, then model
    T-->>C: Ready
    C->>W: Read the input and compute transparency
    W->>D: Write a new PNG
    W-->>C: Finished
    C->>D: Keep a private project copy
    C->>S: Register the path and file facts in the run
    S-->>C: Project file id
    A->>C: Ask for the same job
    C-->>A: Completed, path, id and fingerprint
```

## Components and Key Behaviors

- `packaging/person-tools/list.ts:readPersonTools` checks the release key, file role, OS, CPU architecture and matching versions. A missing offer makes the download unavailable.
- `apps/desktop/src/application/editor/person-tools.ts:PersonTools` installs the clip runtime before the optional photograph weights. Combined progress counts bytes across both downloads.
- `apps/desktop/src/infrastructure/editor/engine-process.ts:EngineProcess.person` owns a utility process for the job. Cancellation can stop native work.
- `packages/video-engine/src/person-models.ts:PersonModels` tries DirectML on Windows and WebGPU on x64 Linux, with CPU fallback. A driver failure can restart work in a CPU process. A photograph runs once, with the CPU memory arena and memory pattern disabled. Its largest intermediate tensors occupy 784 MiB each, and growing the arena can kill the utility process. Clips reuse their buffers between frames.
- `packages/video-engine/src/cut-out.ts:steady` uses measured movement between frames. `withoutFlash` suppresses a single-frame change. A scene change resets temporal history.
- `packages/video-engine/src/person.ts:cutOutPerson` writes a silent VP9 WebM with alpha for a clip and a PNG for a photograph.

## State Management

- `packages/contracts/src/editor-person.ts:personProgressSchema` tracks `NeedsDownload`, `Waiting`, `Running`, `Completed`, `Stopped` and `Failed`. The ETA can be absent while the worker measures its speed.
- An agent's active run registers the result in Studio. For a founder's own job, the page gets a local file and path so it can register the new project file itself.
- Versioned runtime files live in `video/person/clips/` and `video/person/photographs/`. Removing these tools leaves media and cut-outs intact.

## Error Propagation

- Insufficient space returns the missing byte count. A failed or cancelled installation removes the partial files.
- A failed job names the input and reason without giving the page its local path. A stopped job cannot be reported as a successful cut.

## Constants and Enums

- `packages/contracts/src/person-download.ts:PERSON_TOOLS_FILE` names the signed list. `PHOTO_MODEL` names the model shared by the four release targets.
- `packaging/person-tools/sources.ts:SOURCES` pins ONNX Runtime, the clip matte and flow models, and the portrait model. `packaging/person-tools/version.json` identifies the release.

## Related Systems

- [Scene files](scenes.md) own media and its project references.
- [Sound and exports](sound-and-exports.md) can combine the transparent result with other layers and the original sound.
