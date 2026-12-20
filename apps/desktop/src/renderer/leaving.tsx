import { SETUP_ACTION, TOOL_LABEL, type OpenDecision, type RestartEffect } from "@workbench/contracts"
import { useState } from "react"

/** The member's wish to restart Workbench, from any screen. */
export interface Restarting {
  /** What the restart would end, once the host answered that there is something. */
  readonly effects: readonly RestartEffect[]
  /** Workbench is closing. */
  readonly pending: boolean
  /** Restarts at once if that ends nothing, and otherwise shows what it would end. */
  readonly request: () => void
  readonly accept: () => void
  readonly dismiss: () => void
}

export function useRestart(): Restarting {
  const [effects, setEffects] = useState<readonly RestartEffect[]>([])
  const [pending, setPending] = useState(false)
  const ask = async (accepted: readonly RestartEffect[]) => {
    const open = await window.workbench.restart(accepted)
    setEffects(open)
    setPending(open.length === 0)
  }
  return {
    effects, pending,
    request: () => void ask([]),
    accept: () => void ask(effects),
    dismiss: () => setEffects([]),
  }
}

/** Names everything the restart would end before the member confirms it. */
export function RestartNotice({ restarting: { effects, accept, dismiss } }: { restarting: Restarting }) {
  const waits = effects.some(({ kind }) => kind === "deleting")
  return <div className="notice restart" role="alert">
    <p>{effects.map(effectText).join(" ")}</p>
    <div className="ways">
      {!waits && <button type="button" className="primary" onClick={accept}>Restart now</button>}
      <button type="button" className="outlined" onClick={dismiss}>{waits ? "Close" : "Not now"}</button>
    </div>
  </div>
}

/** Says what closing does to an open decision, in the window that stayed open for it. */
export function CloseNotice({ decision: { kind, code } }: { decision: OpenDecision }) {
  return <div className="notice closing" role="alert">
    <p>{kind === "question"
      ? `Workbench still waits for your answer about deleting ${code}. If you close it now, nothing is deleted.`
      : `The delete of ${code} isn’t confirmed yet. If you close Workbench now, the next start shows how it ended. If it shows nothing, nothing was deleted.`}</p>
    <div className="ways">
      <button type="button" className="primary" onClick={() => void window.workbench.close()}>Close now</button>
      <button type="button" className="outlined" onClick={() => void window.workbench.stay()}>Keep open</button>
    </div>
  </div>
}

function effectText(effect: RestartEffect): string {
  switch (effect.kind) {
    case "session": return `Restarting ends the ${TOOL_LABEL[effect.agent]} session and whatever it is doing.`
    case "starting": return `The start of ${TOOL_LABEL[effect.agent]} is cancelled.`
    case "changes": return effect.count === 1 ? "The console’s list of one change goes away. The change stays saved." : `The console’s list of ${effect.count} changes goes away. The changes stay saved.`
    case "question": return `The question about deleting ${effect.code} goes away, and nothing is deleted.`
    case "deleting": return `The delete of ${effect.code} isn’t confirmed yet. Restart once you see how it ended.`
    case "agentUpdate": return `${TOOL_LABEL[effect.agent]} is updating itself. That goes on, but it can look missing until it is done.`
    case "step": return `${stepText(effect)} is cancelled.`
  }
}

function stepText({ tool, action }: Extract<RestartEffect, { kind: "step" }>): string {
  const name = TOOL_LABEL[tool]
  switch (action) {
    case SETUP_ACTION.install: return `The installation of ${name}`
    case SETUP_ACTION.signIn: return `The sign-in to ${name}`
    case SETUP_ACTION.connect: return `Connecting ${name}`
    case SETUP_ACTION.disconnect: return `Disconnecting ${name}`
    case SETUP_ACTION.enable: return `Turning on ${name.toLowerCase()}`
    default: return `A step of ${name}`
  }
}
