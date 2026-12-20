import { DEVICE_ACTION, SETUP_ACTION, TOOL, type RestartEffect } from "@workbench/contracts"

import type { Approval } from "./approval.ts"
import { openDecision } from "./open-decision.ts"
import type { Presence } from "./presence.ts"
import type { RevealChange } from "./reveal-change.ts"
import type { Session } from "./session.ts"
import type { Setup } from "./setup.ts"

interface RestartDependencies {
  readonly session: Pick<Session, "latest" | "starting" | "updating">
  readonly reveals: Pick<RevealChange, "saved">
  readonly approval: Pick<Approval, "current">
  readonly setup: Pick<Setup, "steps">
  readonly presence: Pick<Presence, "state">
  readonly restart: () => void
}

/** Restarts Workbench for an update, but ends nothing the member doesn't know about. */
export class Restart {
  readonly #deps: RestartDependencies
  #leaving = false

  constructor(deps: RestartDependencies) {
    this.#deps = deps
  }

  /** Answers everything the restart would touch, unless the member accepted all of it. Nothing means that it began. */
  request(accepted: readonly RestartEffect[]): RestartEffect[] {
    if (this.#leaving) return []
    const effects = this.#effects()
    const agreed = effects.every(effect => effect.kind !== "deleting" && accepted.some(one => isSame(one, effect)))
    if (!agreed) return effects
    this.#leaving = true
    this.#deps.restart()
    return []
  }

  #effects(): RestartEffect[] {
    const { session: { latest, starting, updating }, reveals: { saved }, approval, setup, presence } = this.#deps
    const decision = openDecision(approval)
    const { action, working } = presence.state
    const steps = setup.steps.map((step): RestartEffect => ({ kind: "step", ...step }))
    const enabling: RestartEffect = { kind: "step", tool: TOOL.routines, action: SETUP_ACTION.enable }
    return [
      ...latest && latest.exitCode === undefined ? [{ kind: "session", id: latest.id, agent: latest.profile.agent } as const] : [],
      ...starting ? [{ kind: "starting", agent: starting } as const] : [],
      ...saved > 0 ? [{ kind: "changes", count: saved } as const] : [],
      ...decision ? [decision] : [],
      ...updating.map(agent => ({ kind: "agentUpdate", agent } as const)),
      ...steps,
      // The Routines page turns the helper on without the setup.
      ...working && action === DEVICE_ACTION.enable && !steps.some(step => isSame(step, enabling)) ? [enabling] : [],
    ]
  }
}

/** Every effect is a flat list of values. */
function isSame(one: RestartEffect, other: RestartEffect): boolean {
  const values = new Map<string, unknown>(Object.entries(other))
  return Object.entries(one).every(([name, value]) => values.get(name) === value)
}
