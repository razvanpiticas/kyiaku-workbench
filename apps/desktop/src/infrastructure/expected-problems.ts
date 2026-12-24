import { UPDATE_PROBLEM, type UpdateProblem } from "@workbench/contracts"
import { SetupFailure } from "@workbench/programs"

import { UpdateFailure } from "../application/updates.ts"

/** How an expected failure of the shared download code reads for an update. */
const DOWNLOAD_PROBLEM: Readonly<Partial<Record<SetupFailure["failure"]["code"], UpdateProblem>>> = {
  offline: UPDATE_PROBLEM.interrupted,
  timeout: UPDATE_PROBLEM.interrupted,
  invalid: UPDATE_PROBLEM.unverified,
  denied: UPDATE_PROBLEM.refused,
}

const FILE_PROBLEM: Readonly<Record<string, UpdateProblem>> = {
  ENOSPC: UPDATE_PROBLEM.space,
  EACCES: UPDATE_PROBLEM.refused,
  EPERM: UPDATE_PROBLEM.refused,
  EROFS: UPDATE_PROBLEM.refused,
}

/** Translates what can be expected to go wrong with an update. Anything else reaches the caller as it is. */
export async function expecting<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    const problem = error instanceof SetupFailure ? DOWNLOAD_PROBLEM[error.failure.code] : fileProblem(error)
    throw problem === undefined ? error : new UpdateFailure(problem, "The update couldn't be prepared", { cause: error })
  }
}

function fileProblem(error: unknown): UpdateProblem | undefined {
  return error instanceof Error && "code" in error && typeof error.code === "string" ? FILE_PROBLEM[error.code] : undefined
}
