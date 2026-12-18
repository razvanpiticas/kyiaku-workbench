export interface SetupOperation {
  readonly operationId: string
  readonly device: string
  readonly profile: string
  readonly tool: string
  readonly action: string
}

export type Admission =
  | { readonly kind: "started" }
  | { readonly kind: "joined", readonly operationId: string }
  | { readonly kind: "busy", readonly running: SetupOperation }

/** An installation belongs to the computer, so every profile shares it. Everything else belongs to one profile. */
const INSTALL = "install"

/** Decides which setup work may run at once. */
export class SetupOperations {
  readonly #running = new Map<string, SetupOperation>()

  admit(operation: SetupOperation): Admission {
    if (this.#running.has(operation.operationId)) return { kind: "joined", operationId: operation.operationId }
    for (const running of this.#running.values()) {
      if (!overlaps(running, operation)) continue
      return running.action === operation.action
        ? { kind: "joined", operationId: running.operationId }
        : { kind: "busy", running }
    }
    this.#running.set(operation.operationId, operation)
    return { kind: "started" }
  }

  /** False for anything reported after the operation ended. */
  accepts(operationId: string): boolean {
    return this.#running.has(operationId)
  }

  release(operationId: string): void {
    this.#running.delete(operationId)
  }
}

function overlaps(left: SetupOperation, right: SetupOperation): boolean {
  if (left.device !== right.device || left.tool !== right.tool) return false
  return left.profile === right.profile || left.action === INSTALL || right.action === INSTALL
}
