import { z } from "zod"

import { exportSizeSchema, fileNameSchema, MOST_MOMENTS } from "./editor.ts"

/** What an agent can do with the video files of this computer. The names are the tools' names on the wire. */
export const VIDEO_ACTION = {
  transcribe: "transcribe_recording",
  export: "export_video",
  follow: "follow_export",
  look: "look_at_moments",
  files: "list_video_files",
  photograph: "photograph_page",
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
  [VIDEO_ACTION.look]: z.strictObject({
    projectId: projectId.optional(),
    lookId: z.uuid().optional().describe("In place of a project: a look, as Benevox's list_looks answered it."),
    pieceId: z.uuid().optional().describe("The piece of the look to see alone, as set_look_piece answered it. The whole look when left out."),
    momentsMs: z.array(z.int().nonnegative()).min(1).max(MOST_MOMENTS, `At most ${MOST_MOMENTS} moments at once.`)
      .describe(`1 to ${MOST_MOMENTS} moments, in milliseconds of the video itself and not of a recording, as get_edit_project answers them in seenAt and atMs. Of a piece, milliseconds from its own beginning; 0 for one that stands still.`),
    isLarge: z.boolean().optional().describe("Of a look: true for pictures twice as large, to see small letters and lines. They cost about four times as much to read."),
  }).refine(({ projectId: project, lookId }) => (project === undefined) !== (lookId === undefined), "Name a project or a look, one of the two.")
    .refine(({ lookId, pieceId, isLarge }) => lookId !== undefined || (pieceId === undefined && isLarge === undefined), "pieceId and isLarge belong to a look."),
  [VIDEO_ACTION.files]: z.strictObject({ projectId }),
  [VIDEO_ACTION.photograph]: z.strictObject({
    url: z.url({ protocol: /^https$/, error: "Name a public page by its whole address, with https." }).max(2_000).describe("The page's whole address, with https. A public one that opens without a sign-in, none of this computer or its network."),
    isDark: z.boolean().optional().describe("True to see it as somebody whose computer is set to dark. Light when left out."),
    fromPx: z.int().nonnegative().optional().describe("Where to go on, as nextPx answered it. The top when left out."),
  }),
} as const
export type TranscribeInput = z.infer<(typeof videoInputSchema)[typeof VIDEO_ACTION.transcribe]>
export type ExportVideoInput = z.infer<(typeof videoInputSchema)[typeof VIDEO_ACTION.export]>
export type LookInput = z.infer<(typeof videoInputSchema)[typeof VIDEO_ACTION.look]>
export type PhotographInput = z.infer<(typeof videoInputSchema)[typeof VIDEO_ACTION.photograph]>
export type ListVideoFilesInput = z.infer<(typeof videoInputSchema)[typeof VIDEO_ACTION.files]>

/** Said to whoever names a file in any other way than by the ids of a project. */
export const ONLY_THE_FOUNDER_ADDS = "Only the founder adds files to a video. Ask them to add it in Benevox: a recording under Project, a picture or a clip under Design, music under Sound. A file for a look goes up with Benevox's own tools, never with this one."

/** What an argument is called that says where a file is. */
const PLACE_OF_A_FILE = /file|folder|path|director/i

/** Whether an agent tried to say where a file is, which no tool takes. Any other argument that a tool doesn't have is named by the schema. */
export function namesAFile(action: VideoAction, args: Readonly<Record<string, unknown>>): boolean {
  return Object.entries(args).some(([name, value]) => !(name in videoInputSchema[action].shape) && PLACE_OF_A_FILE.test(name) || typeof value === "string" && /[\\/]/.test(value))
}
