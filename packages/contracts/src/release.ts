import { z } from "zod"

import { HELPER_PROTOCOL } from "./helper.ts"

export const releaseSchema = z.strictObject({
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  os: z.enum(["win32", "darwin", "linux"]),
  arch: z.enum(["x64", "arm64"]),
  url: z.url({ protocol: /^https$/ }),
  digest: z.string().regex(/^[0-9a-f]{64}$/),
  signature: z.base64(),
  protocol: z.literal(HELPER_PROTOCOL),
})
export type Release = z.infer<typeof releaseSchema>
