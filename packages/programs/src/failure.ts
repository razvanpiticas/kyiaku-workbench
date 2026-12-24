import type { Failure } from "@workbench/contracts"

/** An expected setup failure with a reason that is safe to show. */
export class SetupFailure extends Error {
  readonly failure: Failure

  constructor(code: Failure["code"], reason: string, recovery: Failure["recovery"]) {
    super(reason)
    this.failure = { code, reason, recovery }
  }
}

export const unverified = (reason: string) => new SetupFailure("invalid", `Verification failed. ${reason}`, "retry")
export const offline = (reason: string) => new SetupFailure("offline", `Connection failed. ${reason}`, "retry")
