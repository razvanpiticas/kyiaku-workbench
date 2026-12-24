import { z } from "zod"

import { signedFileSchema } from "./release.ts"

/** The download of the video tools. Its kind is part of what is signed, so it never passes as a release of Workbench. */
export const videoToolsSchema = signedFileSchema.extend({ kind: z.literal("video-tools") })
export type SignedVideoTools = z.infer<typeof videoToolsSchema>

/** What the build says about its archive. It is published beside the archive, and every channel of Workbench signs it with its own key. */
export const builtVideoToolsSchema = videoToolsSchema.omit({ signature: true })
export type BuiltVideoTools = z.infer<typeof builtVideoToolsSchema>

/** The signed list of the one download that this Workbench offers. It stands beside `RELEASE_TRUST_FILE`. */
export const VIDEO_TOOLS_FILE = "video-tools.json"

/** The name of the file inside the video tools that says what else is there. */
export const VIDEO_TOOLS_PARTS_FILE = "parts.json"

const file = z.string().regex(/^[\w.-]+(\/[\w.-]+)*$/)

/** Where each part of the video tools is, from their folder. A newer version may bring another model under another name. */
export const videoToolsPartsSchema = z.strictObject({
  ffmpeg: file,
  ffprobe: file,
  whisper: file,
  /** The speech model, and what the speech program calls the parts of it that know when a word is said. */
  model: z.strictObject({ file, wordTimes: z.string().min(1) }),
  /** The model that finds where somebody speaks. */
  voiceDetection: file,
  /** The recording to practise on, what is said in its first sound, and how loud that is: one byte for each 10 ms. */
  sample: z.strictObject({ file, heard: file, levels: file }),
})
export type VideoToolsParts = z.infer<typeof videoToolsPartsSchema>
