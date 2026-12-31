import type { Entry } from "./entry.ts"

/** All parts of the desktop editor, its video engine and their shared tests. */
export const EDITOR: readonly Entry[] = [
  {
    why: "The video editor's wiring, which every start with a window goes through, and its answers to Benevox's page",
    sources: ["apps/desktop/src/composition/{editor,editor-answers,editor-console}.ts"],
    e2e: ["editor", "start"],
  },
  {
    why: "The video editor's link between Benevox's page and this computer",
    sources: [
      "packages/contracts/src/{editor,editor-files,editor-values,editor-wire}.ts", "apps/desktop/src/preload/editor.ts", "apps/desktop/src/presentation/editor-link.ts",
      "apps/desktop/src/infrastructure/editor/habits-file.ts",
    ],
    e2e: ["editor", "programs", "scenes"],
  },
  {
    why: "The pages in which programs run",
    sources: ["apps/desktop/src/application/editor/program-pages.ts", "apps/desktop/src/infrastructure/editor/closed-window.ts", "apps/desktop/src/preload/program.ts"],
    e2e: ["programs", "scenes"],
  },
  {
    why: "A private window and its project files, including the code the member reads from Studio",
    sources: [
      "packages/contracts/src/{editor-scenes,editor-sight,editor-sound,editor-exports}.ts", "apps/desktop/src/application/editor/made-sounds.ts",
      "apps/desktop/src/application/editor/{scene-files,scene-folder,scene-windows}.ts",
      "apps/desktop/src/infrastructure/editor/{scene-window,scene-place,scene-code-store,member-scenes,made-files}.ts",
    ],
    e2e: ["scenes"],
    unit: [
      "apps/desktop/src/application/editor/scene-folder.test.ts", "apps/desktop/src/application/editor/scene-windows.test.ts",
      "apps/desktop/src/infrastructure/editor/made-files.test.ts", "apps/desktop/src/infrastructure/editor/member-scenes.test.ts",
    ],
  },
  {
    why: "The files that the founder adds: the list of them, what is kept of each, and the address where the page reads them",
    sources: [
      "apps/desktop/src/application/editor/{local-files,file-kinds,line-ups,copies,or-aborted,sample,transcriptions,voice-cleaning}.ts",
      "apps/desktop/src/infrastructure/editor/{file-list-store,file-names,pasted-files,look-files,local-disk,file-window,media-address,byte-range,project-pictures,recording-cache,cached-copies,heard-words-store,kept-sample}.ts", "tests/fixtures/file-window.mjs",
    ],
    e2e: ["editor"],
  },
  {
    why: "The finished videos: the line of exports, their folders, and the pages that draw them",
    sources: [
      "apps/desktop/src/application/editor/{copied-recordings,exports,export-check,export-fault,export-folders,export-list,export-making,export-needs,export-pace,export-plan,export-ports,export-progress,export-run,export-size,export-sound,export-orders,export-scenes,film-sound-parts,film-loudness,drawn-stretches,kept-parts,making-ahead,measured-work,or-aborted}.ts",
      "apps/desktop/src/infrastructure/editor/{computer-folders,export-store,saved-pictures,drawing-pages,part-store,parts-maker}.ts",
    ],
    e2e: ["editor"],
  },
  {
    why: "What an agent does with the videos of this computer",
    sources: [
      "packages/contracts/src/video-actions.ts", "apps/desktop/src/presentation/video-progress.ts",
      "apps/desktop/src/application/editor/{agent-tools,agent-looks,agent-sight,agent-exports,agent-files,page-photos}.ts",
      "apps/desktop/src/infrastructure/editor/{member-projects,member-work,photo-window,project-pages,public-net,sight-files,export-rows,scene-copies}.ts",
      "packages/products/src/benevox/looks.ts",
    ],
    e2e: ["editor"],
  },
  {
    why: "The founder's request to an agent in a tab: which one is free, handing it one line, which project or look it works on, and the comments written for it",
    sources: ["apps/desktop/src/application/editor/{agent-tabs,agent-tabs-ports,agent-work,page-open,agent-failure,editor-comments,unsent-text}.ts"],
    e2e: ["editor"], native: ["handing"],
  },
  {
    why: "How the video engine writes, and what it says when nothing more fits",
    sources: ["packages/video-engine/src/{full-disk,running-program,stretch-intake,sound-part,film-writer,serve-engine}.ts"],
    native: ["full-disk.linux"],
  },
  {
    why: "The video engine, a program of its own that works with the video tools",
    sources: ["packages/video-engine/{src/**,package.json}", "apps/desktop/src/engine.ts", "apps/desktop/src/application/editor/video-engine.ts", "apps/desktop/src/infrastructure/editor/{engine-process,stretch-ports}.ts"],
    e2e: ["editor"], video: "all",
  },
  {
    why: "What somebody measures by hand with the video engine, and the recordings made for it, which no spec uses",
    sources: ["packages/video-engine/measure/**"],
  },
  {
    why: "A stretch of a video as the page encodes it on a video chip",
    sources: ["tests/fixtures/chip-stretch.h264"],
    video: ["exports"], unit: ["packages/video-engine/src/h264-sets.test.ts"],
  },
  {
    why: "What the mixer must give for each case, the same in Benevox",
    sources: ["tests/fixtures/sound-mix-v1.json"],
    unit: ["packages/video-engine/src/sound-mix.test.ts"],
  },
  {
    why: "The sound effects and their responses agree with the preview",
    sources: ["tests/fixtures/sound-effects-v1.json"],
    unit: ["packages/video-engine/src/sound-effects.test.ts"],
  },
  {
    why: "The video tools: their download, their row in Settings, and what puts them together and signs their list",
    sources: [
      "packages/contracts/src/video-tools.ts", "apps/desktop/src/application/editor/{video-tools,video-tools-row,workbench-update}.ts",
      "apps/desktop/src/infrastructure/editor/signed-video-tools.ts", "apps/desktop/src/renderer/{video-editing-row.tsx,finished-parts-row.tsx,file-size.ts}",
      "packaging/video-tools/**", "tests/fixtures/video-tools.mjs",
    ],
    e2e: ["editor"], video: "all",
  },
  {
    why: "The person tools, their separate downloads and the local process that cuts out a person",
    sources: [
      "packages/contracts/src/{person-download,editor-person}.ts", "apps/desktop/src/application/editor/{person-tools,person-cutting}.ts",
      "apps/desktop/src/infrastructure/editor/{signed-person-tools,person-place}.ts", "apps/desktop/src/renderer/person-tools-row.tsx",
      "packaging/person-tools/**", "packages/video-engine/src/{person,person-models,cut-out}.ts",
    ],
    e2e: ["person"],
  },
]
