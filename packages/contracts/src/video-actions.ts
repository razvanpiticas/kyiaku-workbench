import { z } from "zod"

import { exportSizeSchema, fileNameSchema } from "./editor.ts"

/** What an agent can do with the video files of this computer. The names are the tools' names on the wire. */
export const VIDEO_ACTION = {
  transcribe: "transcribe_recording",
  export: "export_video",
  follow: "follow_export",
} as const
export type VideoAction = (typeof VIDEO_ACTION)[keyof typeof VIDEO_ACTION]

const projectId = z.uuid().describe("The project of the video editor, as Benevox's list_edit_projects answered it.")

/** No tool takes a path or a folder. Files get into a project only when the founder picks them. */
export const videoInputSchema = {
  [VIDEO_ACTION.transcribe]: z.strictObject({
    projectId,
    recordingId: z.uuid().describe("The recording, as Benevox's get_edit_project answered it."),
  }),
  [VIDEO_ACTION.export]: z.strictObject({
    projectId,
    fileName: fileNameSchema.optional().describe("What the file is called, without its ending. The project's name when left out."),
    size: exportSizeSchema.optional().describe("How large the picture is. As it was recorded when left out; a larger one isn't sharper."),
  }),
  [VIDEO_ACTION.follow]: z.strictObject({
    exportId: z.string().min(1).max(100).describe("The export, as export_video answered it."),
  }),
} as const
export type TranscribeInput = z.infer<(typeof videoInputSchema)[typeof VIDEO_ACTION.transcribe]>
export type ExportVideoInput = z.infer<(typeof videoInputSchema)[typeof VIDEO_ACTION.export]>

/** Said to whoever names a file in any other way than by the ids of a project. */
export const ONLY_THE_FOUNDER_ADDS = "Only the founder adds recordings. Ask them to open the project and press Add your recording."

/** Whether an agent tried to say where a file is, which no tool takes. */
export function namesAFile(action: VideoAction, args: Readonly<Record<string, unknown>>): boolean {
  return Object.entries(args).some(([name, value]) => !(name in videoInputSchema[action].shape) || typeof value === "string" && /[\\/]/.test(value))
}
