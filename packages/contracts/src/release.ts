import { z } from "zod"

import { HELPER_PROTOCOL } from "./helper.ts"
import { failureSchema } from "./setup.ts"

/** One file that is downloaded: which bytes, for which kind of computer, and the room they take. */
export const signedFileSchema = z.strictObject({
  /** A dev release adds its run number: 0.1.5-dev.42 comes before 0.1.5. */
  version: z.string().regex(/^\d+\.\d+\.\d+(-dev\.\d+)?$/),
  os: z.enum(["win32", "darwin", "linux"]),
  arch: z.enum(["x64", "arm64"]),
  url: z.url({ protocol: /^https$/ }),
  digest: z.string().regex(/^[0-9a-f]{64}$/),
  /** Bytes to download. */
  size: z.int().positive(),
  /** Bytes its content takes once it is unpacked. */
  unpacked: z.int().positive(),
  signature: z.base64(),
})
export type SignedFile = z.infer<typeof signedFileSchema>

export const releaseSchema = signedFileSchema.extend({ protocol: z.literal(HELPER_PROTOCOL) })
export type Release = z.infer<typeof releaseSchema>

const versionSchema = releaseSchema.shape.version

/** Whom a packaged Workbench believes about new releases. Packaging writes it into the program itself. */
export const releaseTrustSchema = z.strictObject({
  /** The folder every release is published in. */
  downloads: z.url({ protocol: /^https$/ }),
  /** Public half of the key that signs releases. */
  key: z.string().startsWith("-----BEGIN PUBLIC KEY-----"),
  /** Who must have signed the program itself. Linux programs, and Windows programs released unsigned, carry no signature of their own. */
  signer: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("organization"), name: z.string().min(1) }),
    z.strictObject({ kind: z.literal("appleTeam"), name: z.string().min(1) }),
    /** One exact certificate that no system trusts. Only test builds have it. */
    z.strictObject({ kind: z.literal("thumbprint"), name: z.string().regex(/^[0-9A-F]{40}$/) }),
  ]).optional(),
})
export type ReleaseTrust = z.infer<typeof releaseTrustSchema>

/** Its name beside the packaged program's main file. */
export const RELEASE_TRUST_FILE = "release-trust.json"

/** Why a version isn't in use. */
export const UPDATE_PROBLEM = {
  /** The download never finished, because the connection or Workbench ended. */
  interrupted: "interrupted",
  unverified: "unverified",
  /** The download and the program it holds don't fit on the disk. */
  space: "space",
  /** This computer refused the files for another reason. */
  refused: "refused",
  /** The new app or its helper didn't start, so the previous pair was kept. */
  start: "start",
  unexpected: "unexpected",
} as const
export type UpdateProblem = (typeof UPDATE_PROBLEM)[keyof typeof UPDATE_PROBLEM]

/** The versions beside the installed one, as every version of Workbench reads them. */
export const bundlesSchema = z.strictObject({
  schema: z.literal(1),
  /** Runs instead of the installed version. */
  active: versionSchema.optional(),
  /** Verified and waiting for a restart. */
  next: versionSchema.optional(),
  /** Started for the first time and not proven yet. */
  trial: versionSchema.optional(),
  failed: z.strictObject({ version: versionSchema, problem: z.enum(UPDATE_PROBLEM) }).optional(),
})
export type Bundles = z.infer<typeof bundlesSchema>

export const updateEventSchema = z.strictObject({
  type: z.literal("update"),
  /** The version that is running. */
  version: versionSchema,
  /** Missing in a copy that can't update itself, such as one run from its source. */
  update: z.discriminatedUnion("status", [
    z.strictObject({ status: z.literal("checking") }),
    z.strictObject({ status: z.literal("current") }),
    /** The release host couldn't be reached. Nothing is known to be wrong. */
    z.strictObject({ status: z.literal("unchecked") }),
    z.strictObject({ status: z.literal("downloading"), version: versionSchema, progress: z.number().min(0).max(1).optional() }),
    z.strictObject({ status: z.literal("ready"), version: versionSchema }),
    /** Without a version, the release itself couldn't be verified. */
    z.strictObject({ status: z.literal("failed"), version: versionSchema.optional(), failure: failureSchema }),
  ]).optional(),
})
export type UpdateEvent = z.infer<typeof updateEventSchema>
export type Update = NonNullable<UpdateEvent["update"]>

/** Tells a newer version which installed program started it. Startup entries and restarts go through that one. */
export const INSTALLED_SWITCH = "--installed-program"
