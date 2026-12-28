import { z } from "zod"

/** Values that the schemas of the video editor's link are made of. */

export const milliseconds = z.int().nonnegative()
export const bytes = z.int().nonnegative()
/** SHA-256 of a recording's size and of blocks spread over it. */
export const fingerprint = z.string().regex(/^[0-9a-f]{64}$/)
