# Video editor

Workbench owns the local files, windows, media processing and final files for the Benevox editor. The desktop entry is `apps/desktop/src/composition/editor.ts:openEditor`. The engine is a separate package.

## Directory Layout

```
kyiaku-workbench/
|-- apps/desktop/src/
|   |-- application/editor/       # Use cases, job state and ports
|   |-- composition/              # Editor wiring and page answers
|   |-- infrastructure/editor/    # Local files, windows and signed downloads
|   |-- preload/editor.ts         # Page bridge and private ports
|   |-- presentation/             # Editor link and the session tool server
|   |-- renderer/                 # Local Settings rows
|   `-- engine.ts                 # Utility process entry
|-- packages/
|   |-- contracts/src/            # Schemas for the page and the agent
|   `-- video-engine/src/         # Media jobs, sound workers and model execution
|-- packaging/
|   |-- person-tools/             # Model sources, notices, archives and lists
|   `-- video-tools/              # Media tools and their publisher information
`-- tests/
    |-- affected/                 # Test selection
    |-- contracts/                # Interactions across package boundaries
    |-- e2e/                      # Workbench with local product pages
    |-- fixtures/                 # Shared contracts and helpers
    `-- video/                    # Jobs with installed tools
```

## Key File Locations

| Concern | Start here | Related files |
| --- | --- | --- |
| Page requests and events | `apps/desktop/src/presentation/editor-link.ts:EditorLinkDesk` | `packages/contracts/src/editor.ts` combines the file, scene, person, sound, sight and export schemas |
| Agent requests | `apps/desktop/src/presentation/bridge.ts:Bridge` | `packages/contracts/src/video-actions.ts:VIDEO_ACTION` and `apps/desktop/src/composition/session-server.ts` |
| Signed-in project and media | `apps/desktop/src/infrastructure/editor/member-scenes.ts:MemberScenes` | `scene-code-store.ts` and `file-list-store.ts` beside it |
| Window lifecycle | `apps/desktop/src/application/editor/scene-windows.ts:SceneWindows` | `apps/desktop/src/infrastructure/editor/scene-window.ts:SceneScreens` |
| Media work | `packages/video-engine/src/jobs.ts:ENGINE_JOBS` | `serve-engine.ts:serveEngine` and `apps/desktop/src/infrastructure/editor/engine-process.ts` |
| Completed parts | `apps/desktop/src/application/editor/kept-parts.ts:KeptParts` | `apps/desktop/src/infrastructure/editor/part-store.ts:SqlitePartStore` |
| Optional tools | `packaging/person-tools/version.json` | `sources.ts` pins downloads, `build.ts` builds each target, `list.ts` signs the offers |

## Where to Add New Code

- Register each page operation in the contract and the matching answers in `apps/desktop/src/composition/editor-answers.ts`. Keep older pages on the operations they advertise.
- Add an editor use case in `application/editor/`. Put device and network access behind its ports in `infrastructure/editor/`.
- Add a media job to the engine contract and dispatcher. Give the desktop only the port it needs.
- Keep shared bytes and naming consistent with the [workspace conventions](../../system-wide/structure.md#special-directories). Editor test selection lives in `tests/affected/editor-map.ts:EDITOR`.
- The [architecture](architecture.md) links the owning flows. Generated tools and local test media stay under the ignored `artifacts/` tree.
