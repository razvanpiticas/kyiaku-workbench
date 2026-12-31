import { z } from "zod"

import { MOST_MOMENTS } from "./editor.ts"
import { exportKindSchema, exportSizeSchema, fileNameSchema, requestedPartSchema, rowsSchema, rowValuesSchema } from "./editor-exports.ts"
import { scenePathSchema } from "./editor-scenes.ts"
import { checkInputSchema, compareInputSchema, hearInputSchema, seeInputSchema } from "./editor-sight.ts"

/** What an agent can do with the video files of this computer. The names are the tools' names on the wire. */
export const VIDEO_ACTION = {
  transcribe: "transcribe_recording",
  export: "export_video",
  follow: "follow_export",
  look: "look_at_moments",
  files: "list_video_files",
  put: "put_scene_files",
  get: "get_scene_files",
  person: "cut_out_person",
  see: "see_video",
  compare: "compare_pictures",
  hear: "hear_video",
  check: "check_video",
  photograph: "photograph_page",
} as const
export type VideoAction = (typeof VIDEO_ACTION)[keyof typeof VIDEO_ACTION]

const projectId = z.uuid().describe("The project of the video editor, as Benevox's list_edit_projects answered it.")

const source = z.string().min(1).refine(path => !path.includes("\0"), "Give a file or folder on this computer.")
const projectFile = z.union([z.hash("sha256"), z.uuid()]).describe("The file from put_scene_files or list_video_files, or its id in the project.")

/** Local paths belong to the folder and the agent's inspection tools alone. */
export const videoInputSchema = {
  [VIDEO_ACTION.see]: seeInputSchema,
  [VIDEO_ACTION.compare]: compareInputSchema,
  [VIDEO_ACTION.hear]: hearInputSchema,
  [VIDEO_ACTION.check]: checkInputSchema,
  [VIDEO_ACTION.get]: z.strictObject({
    projectId,
    into: source.describe("An absolute path to a folder of your own on this computer. Existing files are left untouched."),
    paths: z.array(scenePathSchema).min(1).optional().describe("Which project paths to take. Leave out for the whole folder."),
  }),
  [VIDEO_ACTION.person]: z.strictObject({
    projectId,
    file: projectFile.optional(),
    path: source.optional().describe("In place of file, the absolute path of a photograph or clip of yours."),
    to: scenePathSchema.optional().describe("A folder in the project for the result. Leave out for the project's root."),
  }).refine(({ file, path }) => (file === undefined) !== (path === undefined), "Name a file or a path, one of the two."),
  [VIDEO_ACTION.put]: z.strictObject({
    projectId,
    runId: z.uuid().describe("The active run that start_run answered for this project."),
    from: z.union([source, z.array(source).min(1)]).optional().describe("An absolute path to your folder or a list of files. A folder keeps its structure."),
    to: scenePathSchema.optional().describe("A folder in the project, from its root. Leave out for the root itself."),
    keepHere: z.array(scenePathSchema).optional().describe("Names or patterns such as lib/**/*.js, relative to your folder, for texts that must stay on this computer."),
    gone: z.array(scenePathSchema).min(1).optional().describe("Paths in the project to take out. The original files stay."),
    asVoice: z.array(scenePathSchema).optional().describe("Sounds in the folder in which somebody speaks."),
  }).refine(({ from, gone }) => from !== undefined || gone !== undefined, "Say which files to add or take out."),
  [VIDEO_ACTION.transcribe]: z.strictObject({
    projectId,
    recordingId: z.uuid().optional().describe("The recording, as Benevox's get_edit_project answered it."),
    file: projectFile.optional(),
  }).refine(({ recordingId, file }) => (recordingId === undefined) !== (file === undefined), "Name a recordingId or a file, one of the two."),
  [VIDEO_ACTION.export]: z.strictObject({
    projectId,
    kind: exportKindSchema.optional(),
    picturesASecond: z.number().positive().optional().describe("Defaults to the project's rate, or 25 for a GIF."),
    isFullColour: z.boolean().optional(), isHdr: z.boolean().optional(),
    part: requestedPartSchema.optional(),
    rows: z.union([rowsSchema, source]).optional().describe("One object per file to make, or the absolute path of a CSV or JSON file on this computer. A picture may be a project file or an absolute path."),
    values: rowValuesSchema.optional().describe("For each scene id, an object mapping its setting ids to column names."),
    nameBy: z.string().min(1).optional().describe("The column of names for the finished files."),
    fileName: fileNameSchema.optional().describe("What the file is called, without its ending. The project's name when left out."),
    size: exportSizeSchema.optional().describe("Defaults to the project's size, or Hd720 for a GIF. Scenes draw at the chosen size. Making a recording larger adds no detail."),
  }),
  [VIDEO_ACTION.follow]: z.strictObject({
    exportId: z.string().min(1).max(100).describe("The export, as export_video answered it."),
    stop: z.boolean().optional(), goOn: z.boolean().optional(),
  }).refine(({ stop, goOn }) => !stop || !goOn, "Choose either stop or goOn."),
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
export type FollowExportInput = z.infer<(typeof videoInputSchema)[typeof VIDEO_ACTION.follow]>
export type LookInput = z.infer<(typeof videoInputSchema)[typeof VIDEO_ACTION.look]>
export type PhotographInput = z.infer<(typeof videoInputSchema)[typeof VIDEO_ACTION.photograph]>
export type ListVideoFilesInput = z.infer<(typeof videoInputSchema)[typeof VIDEO_ACTION.files]>
export type PutSceneFilesInput = z.infer<(typeof videoInputSchema)[typeof VIDEO_ACTION.put]>
export type GetSceneFilesInput = z.infer<(typeof videoInputSchema)[typeof VIDEO_ACTION.get]>
export type CutOutInput = z.infer<(typeof videoInputSchema)[typeof VIDEO_ACTION.person]>

/** Said to whoever names a file in any other way than by the ids of a project. */
export const ONLY_THE_FOUNDER_ADDS = "This tool takes ids alone. A file of yours goes into the video with put_scene_files. Ask the founder to add a recording under Project."

/** What an argument is called that says where a file is. */
const PLACE_OF_A_FILE = /file|folder|path|director/i

/** Whether an agent tried to send a path to a tool that takes ids. */
export function namesAFile(action: VideoAction, args: Readonly<Record<string, unknown>>): boolean {
  if (action === VIDEO_ACTION.put || action === VIDEO_ACTION.get || action === VIDEO_ACTION.person || action === VIDEO_ACTION.see || action === VIDEO_ACTION.compare || action === VIDEO_ACTION.hear) return false
  return Object.entries(args).some(([name, value]) => {
    if (action === VIDEO_ACTION.export && name === "rows") return false
    return !(name in videoInputSchema[action].shape) && PLACE_OF_A_FILE.test(name) || typeof value === "string" && /[\\/]/.test(value)
  })
}
