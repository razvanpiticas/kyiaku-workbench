import { DEVICE_ACTION, SETUP_ACTION, TOOL, TOOL_LABEL, type RestartEffect } from "@workbench/contracts"

import type { Exports } from "./editor/exports.ts"
import type { VideoTools } from "./editor/video-tools.ts"
import type { Presence } from "./presence.ts"
import type { RevealChange } from "./reveal-change.ts"
import type { RoutineRunner } from "./routine-runner.ts"
import type { Sessions } from "./sessions.ts"
import type { Setup } from "./setup.ts"

interface RestartDependencies {
  readonly sessions: Pick<Sessions, "state" | "starting" | "updating">
  readonly reveals: Pick<RevealChange, "saved">
  readonly setup: Pick<Setup, "steps">
  readonly presence: Pick<Presence, "state">
  readonly routines: Pick<RoutineRunner, "running">
  /** Missing in a copy that offers none. */
  readonly videoTools: Pick<VideoTools, "isDownloading"> | undefined
  /** Missing in the same copies. */
  readonly exports: Pick<Exports, "underWay"> | undefined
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
    const agreed = effects.every(effect => accepted.some(one => isSame(one, effect)))
    if (!agreed) return effects
    this.#leaving = true
    this.#deps.restart()
    return []
  }

  #effects(): RestartEffect[] {
    const { sessions: { state: { sessions }, starting, updating }, reveals: { saved }, setup, presence, routines: { running }, videoTools, exports } = this.#deps
    const { action, working } = presence.state
    const steps = setup.steps.map((step): RestartEffect => ({ kind: "step", ...step }))
    const enabling: RestartEffect = { kind: "step", tool: TOOL.routines, action: SETUP_ACTION.enable }
    return [
      ...sessions.filter(({ exitCode }) => exitCode === undefined).map(({ id, shell, folder, agent }) =>
        ({ kind: "session", id, folder, ...agent ? { name: TOOL_LABEL[agent.tool], agent: agent.tool } : { name: shell.label } } as const)),
      ...starting.map(agent => ({ kind: "starting", agent } as const)),
      ...running.map(name => ({ kind: "routine", name } as const)),
      ...saved > 0 ? [{ kind: "changes", count: saved } as const] : [],
      ...updating.map(agent => ({ kind: "agentUpdate", agent } as const)),
      ...videoTools?.isDownloading ? [{ kind: "videoTools" } as const] : [],
      ...(exports?.underWay() ?? []).map(name => ({ kind: "export", name } as const)),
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
