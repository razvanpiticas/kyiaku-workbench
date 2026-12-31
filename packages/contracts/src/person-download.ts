import { z } from "zod"

import { signedFileSchema } from "./release.ts"

/** Beside the list of video tools. The signed kind prevents using a photograph model as an archive of programs. */
export const PERSON_TOOLS_FILE = "person-tools.json"
export const PHOTO_MODEL = "photo.onnx"

const clips = signedFileSchema.extend({ kind: z.literal("person-tools") })
const photographs = signedFileSchema.extend({ kind: z.literal("person-photographs") })
export const personDownloadSchema = z.strictObject({ clips, photographs })
export const builtPersonDownloadSchema = z.strictObject({
  clips: clips.omit({ signature: true }),
  photographs: photographs.omit({ signature: true }),
})
export type PersonDownload = z.infer<typeof personDownloadSchema>
export type BuiltPersonDownload = z.infer<typeof builtPersonDownloadSchema>
