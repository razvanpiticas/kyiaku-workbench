# Preparing sound and making finished files

## Overview

The page chooses a film, its frame range and the format. Workbench prepares the sound, reuses parts shared with earlier orders, joins an output in the chosen format and checks the result before giving it the destination name.

## File Tree

```
apps/desktop/src/
|-- application/editor/
|   |-- made-sounds.ts         # Prepared audio and analysis
|   |-- transcriptions.ts      # Voice and recording transcripts
|   |-- agent-exports.ts       # Agent options and rows
|   |-- exports.ts             # Queue and controls
|   |-- export-orders.ts       # Partial orders
|   |-- export-needs.ts        # Limits, space and required parts
|   |-- export-run.ts          # One running order
|   |-- export-scenes.ts       # Scene names and the remaining work
|   |-- export-progress.ts     # Share complete and time remaining
|   |-- export-sound.ts        # Resolve source and prepared sounds
|   |-- film-sound-parts.ts    # Reusable audio work
|   |-- drawn-stretches.ts     # Stretches from page ports
|   |-- export-check.ts        # Failed part detection and retry
|   |-- kept-parts.ts          # Ownership and retention rules
|   `-- making-ahead.ts        # Render requested parts in advance
`-- infrastructure/editor/
    |-- recording-cache.ts     # Sound, measurements and copies
    |-- export-rows.ts         # Local CSV, JSON and image references
    |-- part-store.ts          # SQLite and part files
    |-- export-store.ts        # Compatible history lists
    |-- saved-pictures.ts      # Single PNG handoff
    `-- engine-process.ts      # Jobs and cancellation
packages/
|-- contracts/src/
|   |-- editor-exports.ts      # Formats, options and state
|   `-- editor-sound.ts        # Ordered effects, curves and groups
`-- video-engine/src/
    |-- hear-recording.ts      # Transcript parts in file time
    |-- quiet-points.ts        # Shared cuts and audible word starts
    |-- sound-speed.ts         # Speed, direction and pitch
    |-- stretch-host.ts        # Signalsmith runtime
    |-- sound-effects.ts       # Effect state and controls
    |-- sound-mix.ts           # Lane, group and master mix
    |-- sound-part.ts          # Sound part and edge fades
    |-- bands.ts               # Frequency measurements
    |-- beats.ts               # Beat times and tempo
    |-- copies.ts              # Play, full and HDR parts
    |-- stretch-intake.ts      # Receive frames or encoded stretches
    |-- export-kinds.ts        # Encoder arguments and capability trial
    |-- hdr-light.ts           # Peak and frame-average light
    |-- film-writer.ts         # Select the writer
    |-- join-film.ts           # Joined output
    |-- join-check.ts          # Format-specific checks
    `-- film-check.ts          # Completed file checks
```

## System Boundary

```mermaid
flowchart LR
    Page[Benevox page] --> Queue
    Agent[Agent in a tab] --> Page
    subgraph Workbench
        Queue[Exports] --> Runner[ExportRun]
        Runner --> Audio[FilmSoundParts]
        Runner --> Video[DrawnStretches]
        Video --> Engine[Video engine]
        Audio --> Engine
        Runner --> Index[(Part index)]
    end
    Page -->|Picture port| Video
    Engine --> Tools[ffmpeg and ffprobe]
    Engine --> File[(Chosen destination)]
```

## Domain Model

```mermaid
classDiagram
    Exports "1" o-- "0..*" KeptExport
    KeptExport "1" --> "1" VideoExport
    KeptExport "1" --> "0..1" ExportOrder
    Exports --> ExportRun
    ExportRun --> FilmSoundParts
    ExportRun --> DrawnStretches
    KeptParts --> PartStore
    PartStore <|.. SqlitePartStore
    ExportFiles ..|> ExportStore
    SoundMix "1" o-- "0..*" PlacedSound
    PlacedSound "1" o-- "0..*" SoundEffect
```

## Entry Points

- `apps/desktop/src/application/editor/transcriptions.ts:Transcriptions.write` queues one recording or voice file at a time. `Transcriptions.read` returns the saved parts after the requested part number.
- `apps/desktop/src/application/editor/made-sounds.ts:MadeSounds.make` prepares a file. `MadeSounds.measure` schedules bands or beats. The page can poll by key.
- `apps/desktop/src/application/editor/exports.ts:Exports.start` accepts an order. `Exports.add` completes a split order. `Exports.estimate` and `Exports.fits` run before an order is made.
- `export_video` asks the project page to build the order. `follow_export` returns status, scene and row progress. It can stop or continue an export.
- `pictures.save` uses `apps/desktop/src/infrastructure/editor/saved-pictures.ts:SavedPictures` for a single PNG.

## Data Flow and Sequence Diagrams

### Find the cuts beside a spoken word

```mermaid
flowchart LR
    File[Voice file or recording] --> Audio[16 kHz mono samples]
    File --> Peaks[Peak level every 10 ms]
    Audio --> Speech[Whisper word times]
    Peaks --> Edges[Choose edges for the whole part]
    Speech --> Edges
    Edges --> Cuts[Find quiet cut points]
    Cuts --> Short[Check short words between two shared cuts]
    Short --> Part[Save the transcript part]
    Part --> Page[Send the words to the page]
```

`packages/video-engine/src/hear-recording.ts:hearRecording` passes the recogniser’s estimates and the file’s measured levels to `quiet-points.ts:atQuietPoints`. The two sides of a cut between touching words share one time. After a silence, the cut can fall in the quiet before the word. The page uses `startMs` and `endMs` for cuts and `saidMs` to light a word or trigger a scene when the sound begins.

Two cuts can fall in the same quiet stretch after a short word. For example, in “once a day” both can land after “a”. `recoverShortWords` checks spans of at most 100 ms between two shared cuts. When the span has no sustained sound, it looks for a separate rise in the preceding word that fits wholly inside the recogniser’s estimate for the short word. Both neighbours must keep a rise of their own.

For a rise to count, two consecutive 10 ms readings must each exceed the local calm level by more than 10 dB. The dips between rises must last at least 20 ms and reach at least 6 dB below both adjacent peaks. The engine moves each shared cut to the quietest point in its dip, up to 120 ms away. A single click, a repeated syllable outside the estimated word and a gap already identified as silence leave the cuts alone.

### Export a selected part

```mermaid
sequenceDiagram
    participant P as Page
    participant Q as Exports
    participant D as Part store
    participant E as Video engine
    participant F as Destination
    P->>Q: Frame range, stretches, sound order and format
    Q->>D: Resolve keys and hold reusable parts
    D-->>Q: Available picture and sound parts
    loop Missing parts
        Q->>P: Ask for drawn stretch when needed
        P-->>E: Encoded or raw frames
        Q->>E: Mix original timeline including effect history
        E-->>Q: Part size and digest
        Q->>D: Register part and project reference
    end
    Q->>E: Join in order and verify
    E->>F: Write unfinished output
    E-->>Q: Checked output or suspect part
    Q->>F: Give a verified output its final name
    Q-->>P: Final status
```

## Components and Key Behaviors

- `packages/video-engine/src/sound-speed.ts:playAtSpeed` uses the speed curve and pitch in the prepared sound's own time. Bands are available every 10 ms.
- At speeds from 50% to 200% in either direction, `packages/video-engine/src/stretch-host.ts:beginStretch` reads every 10 ms. If any point falls outside that range, it uses a 36 ms analysis window every 1.5 ms for the whole clip. At ten times normal speed that advances the source by 15 ms per read, so a short sound between two reads is still heard. The next ordinary clip gets the default window again. `apps/desktop/src/application/editor/made-sounds.ts:RULE` identifies this version in the cache.
- `packages/video-engine/src/sound-mix.ts:SoundMix` uses lane, group and master effects. A negative control time on an ordered effect or pitch curve keeps the bend that began before a split. The web preview uses the same mixer and effects.
- `apps/desktop/src/application/editor/film-sound-parts.ts:FilmSoundParts` retains earlier samples for effects. `soundFromMs` places the complete sound order on a selected range. Only the range ends get the edge fades.
- `packages/video-engine/src/loudness-check.ts:heardInPart` measures the decoded sound in 100 ms intervals and checks true peak in the same pass. It skips AAC priming and padding. Full-colour MP4, HDR MP4 and WebM keep lossless parts, so the engine tests each with the final encoder before joining them. The codec is part of the cache key.
- `apps/desktop/src/application/editor/film-loudness.ts:corrected` adjusts the mix when the file would miss the target. If the limiter absorbed most of the first correction, the second uses the measured change in loudness per decibel of gain. It accounts separately for any reduction to meet the true peak limit. Cache lookup and export make the same decisions, with at most three mixes in total.
- `apps/desktop/src/application/editor/making-ahead.ts:MakingAhead` accepts a priority ordering or subset and reports the available indexes. Stopping with `keepsPlaying` leaves the playable snapshots available.
- `apps/desktop/src/infrastructure/editor/export-rows.ts:ExportRows.read` resolves row data from local CSV or JSON or accepts objects. Picture references become local ids before reaching the page. A failed row leaves later rows eligible.
- `packages/video-engine/src/film-writer.ts:writeFilm` selects a writer. The H.264 writer gives the last AAC packet only the samples left in the film. `packages/video-engine/src/join-film.ts:formatsAt` puts ProRes, full-colour H.264 and AV1 back on the exact frame clock after the whole-millisecond times of the Matroska parts. The MOV and MP4 movie clocks count 48,000 ticks per second. `packages/video-engine/src/hdr-light.ts:HdrLight` accumulates picture light levels for the HDR file.

## Configuration and Options

| Encoding | Pictures | Sound |
| --- | --- | --- |
| MP4 | H.264 with 4:2:0 or full-colour 4:4:4 sampling | AAC |
| HDR MP4 | 10-bit AV1, Rec. 2020, PQ and content light levels | AAC |
| MOV | ProRes 4444 with alpha | 24-bit PCM |
| WebM | VP9 with alpha | Opus |
| GIF | One palette for the film | None |
| Pictures | Numbered PNGs in a new folder | None |

- `packages/contracts/src/editor-exports.ts:FILE_ENCODINGS` maps the requested format to its encoding. `exportSizeSchema` includes 720p through 8K and the recorded size.
- `packages/contracts/src/editor-sound.ts:orderedEffectSchema` defines effect kinds and values. The shared control schema permits an offset into an existing curve.

## State Management

- `Transcriptions` keys saved words by file fingerprint, track and language. A completed transcript keeps its original times. After an interruption the next request resumes after the last saved part.
- `apps/desktop/src/infrastructure/editor/export-store.ts:exportsSchema` records status, destination, optional order and held keys. Compatible orders use `exports.json`. Additional formats and sizes use `other-exports.json`. Stopped work uses `stopped-exports.json`.
- `ExportScenes` counts the frames still to draw in each scene. `ExportProgress` uses that estimate and the measured pace of the export. A long first picture counts toward that pace even when the preview was quick. While scenes are being drawn, the percentage cannot get ahead of the share of the picture work completed. Time spent asleep or explicitly waiting stays out of the measurement. `Exports.estimate` sends `slowestScene` for the most expensive scene in the missing stretches.
- `Exports.stop` retains useful parts. `Exports.goOn` asks the current page for a fresh order referring to the stopped id. `Exports.drop` ends recovery. Closing Workbench and recovery after a crash both set `wasClosed`. `KeptParts.clear` reports the keys actually removed. `ExportList.partsCleared` marks only the stopped orders that held those keys with `partsWereCleared`. Both flags survive restart.
- `packages/video-engine/src/parts-version.ts:PARTS_VERSION` changes with files that affect reusable output. Encoded audio and PCM have distinct keys.

## Database

```mermaid
erDiagram
    kept {
        TEXT name PK
        TEXT value
    }
    parts {
        TEXT key PK
        TEXT ending
        INTEGER bytes
        TEXT sha256
        TEXT about
        INTEGER used_at
    }
    uses {
        TEXT project PK
        TEXT key PK, FK
    }
    exports {
        TEXT id PK
        TEXT project
        INTEGER part_count
    }
    made_of {
        TEXT export PK, FK
        TEXT key PK, FK
    }
    not_copied {
        TEXT fingerprint PK
    }
    copied_right {
        TEXT fingerprint PK
    }
    parts ||--o{ uses : used_by
    exports ||--o{ made_of : includes
    parts ||--o{ made_of : used_in
```

- `apps/desktop/src/infrastructure/editor/part-store.ts:TABLES` defines SQLite strict tables. Foreign keys to parts and exports cascade on deletion. Project ids identify Studio projects and have no local parent table.
- `parts_by_use` indexes `parts.used_at`. `uses_by_key` and `made_of_by_key` index the respective `key` columns.

## Error Propagation

- An unsupported encoding, missing input or lack of room blocks the order before a destination is replaced.
- `apps/desktop/src/application/editor/export-check.ts:ExportCheck` tracks suspect parts. The writer checks input digests. A completed file must pass its format and timing checks.
- Cancellation removes partial destinations. A stopped export can reuse validated parts after restart.

## Related Systems

- [Scenes and inspection](scenes.md) supply picture sources and check results. [Person cut-outs](person-cutting.md) provide transparent inputs.
