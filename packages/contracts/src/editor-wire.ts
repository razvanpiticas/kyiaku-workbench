/**
 * The names both sides of the video editor's link use. They stand apart from the schemas in `editor.ts`, so the preload
 * that every page of the product loads stays a few lines.
 */

/** Raised only when an older page could no longer use a newer Workbench. What is added arrives as an ability. */
export const EDITOR_LINK_VERSION = 1

/** Under this name the product's own pages find Workbench on their window. */
export const EDITOR_GLOBAL = "kyiakuEditor"

/** Names the origin whose pages get the link, on the command line of the view's process. */
export const EDITOR_ORIGIN_SWITCH = "--workbench-editor-origin"

/** The scheme under which a page reads the files that the founder added. The files never pass through the link. */
export const MEDIA_SCHEME = "kyiaku-media"

/** A copy of a recording is made and read in parts of this length. */
export const COPY_PART_MS = 4_000

/** The longest question and the longest answer, in characters of JSON. */
export const LINK_LIMIT = 8_000_000

/** Names the message in which a page's window gets the port for the pictures of a stretch. */
export const STRETCH_PORT = "kyiakuEditor.stretchPort"
/** The same for the port to the window of a program. */
export const PROGRAM_PORT = "kyiakuEditor.programPort"

/** Tells the preload that it stands in the window of a program, on the command line of that one's process. */
export const PROGRAM_SWITCH = "--workbench-program"
/** Brings that window's document its port. */
export const PROGRAM_CHANNEL = "program:port"

export const EDITOR_CHANNEL = {
  ask: "editor:ask",
  event: "editor:event",
  port: "editor:port",
  drop: "editor:drop",
} as const

/** A file that was dropped on the page, as the preload passes it on. Only the preload can read its path. */
export interface DroppedFile {
  readonly name: string
  /** Empty for a file that isn't on the computer's disk, such as one out of an archive or one that the page made. */
  readonly path: string
}

/** What a page of the product finds on its window. Questions, answers and events are JSON, by the schemas in `editor.ts`. */
export interface KyiakuEditor {
  readonly version: typeof EDITOR_LINK_VERSION
  /** Takes a question and answers it. Rejects for a page that may not ask and for a question that can't be read. */
  ask(question: string): Promise<string>
  /** Calls the listener for every event until the returned function runs. */
  hear(listener: (event: string) => void): () => void
  /**
   * Adds dropped files, and answers like "recordings.pick". Comes with the ability "recordings". With what they are for, one
   * of `fileUseSchema` or "Anything", it answers like "files.pick" and comes with "files"; one without a place on the disk is
   * then "NotHere".
   */
  takeDropped(files: readonly File[], use?: string): Promise<string>
}
