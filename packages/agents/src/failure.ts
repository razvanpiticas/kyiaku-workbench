import type { Result } from "@workbench/contracts"
import { SetupFailure } from "@workbench/programs"

export const unsupported = (reason: string) => new SetupFailure("unsupported", reason, "instructions")
export const denied = (reason: string) => new SetupFailure("denied", `Permission denied. ${reason}`, "retry")

/** Turns expected failures into results. Anything else reaches the caller's boundary. */
export async function settle<T>(work: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, value: await work() }
  } catch (error) {
    const expected = error instanceof SetupFailure ? error : fromFileError(error)
    if (expected) return { ok: false, error: expected.failure }
    throw error
  }
}

function fromFileError(error: unknown): SetupFailure | undefined {
  if (!(error instanceof Error) || !("code" in error)) return undefined
  switch (error.code) {
    case "EACCES":
    case "EPERM":
    case "EROFS":
      return denied("Workbench can't write to the install folder.")
    case "ENOSPC":
      return new SetupFailure("denied", "There isn't enough free disk space.", "retry")
    default:
      return undefined
  }
}
