import type { Failure } from "@workbench/contracts"

/** The product itself refused this agent. Connecting again, perhaps with another account, is the way on. */
export function isAccessDenied(failure: Failure | undefined): boolean {
  return failure?.code === "denied" && failure.recovery === "connect"
}

export function failureText(failure: Failure): string {
  return isAccessDenied(failure) ? `Access denied. ${failure.reason}` : failure.reason
}
