import type { FileProblem } from "./jobs.ts"

/** The founder's file is the reason, not the engine. */
export class UnusableFile extends Error {
  readonly problem: FileProblem

  constructor(problem: FileProblem, reason: string) {
    super(reason)
    this.problem = problem
  }
}
