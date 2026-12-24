import { SetupFailure } from "@workbench/programs"

import { UpdateFailure } from "../application/updates.ts"

/** A problem told in Workbench's own fixed words. They name no path, account or address, so the log may repeat them. */
export class PlainError extends Error {}

/** Names an error for the log. Any other message can hold paths and account names, so it stays out. */
export function safeCause(error: unknown): string {
  if (error instanceof PlainError) return error.message
  if (error instanceof SetupFailure) return error.failure.code
  if (error instanceof UpdateFailure) return error.cause === undefined ? error.message : `${error.problem} (${safeCause(error.cause)})`
  if (!(error instanceof Error)) return "unknown"
  return "code" in error && typeof error.code === "string" ? error.code : error.name
}
