import { SETUP_ACTION, TOOL_LABEL, type RestartEffect } from "@workbench/contracts"
import { useEffect, useRef, useState } from "react"

import { folderName } from "./folder.ts"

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

/**
 * Names everything the restart would end before the member confirms it. Like every question it takes the keyboard, on
 * the answer that ends nothing, and Escape is that answer too. The keyboard goes back to where it was.
 */
export function RestartNotice({ restarting: { effects, accept, dismiss } }: { restarting: Restarting }) {
  const keep = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const before = document.activeElement
    keep.current?.focus()
    return () => {
      const lost = document.activeElement === null || document.activeElement === document.body
      if (lost && before instanceof HTMLElement && before.isConnected) before.focus()
    }
  }, [])
  return <div
    className="notice restart"
    role="alertdialog"
    aria-label="Restart Workbench"
    aria-describedby="restart-effects"
    onKeyDown={event => {
      if (event.key !== "Escape") return
      // The same key press must not leave full screen as well.
      event.preventDefault()
      dismiss()
    }}
  >
    <p id="restart-effects">{effects.map(effect => effectText(effect)).join(" ")}</p>
    <div className="ways">
      <button type="button" className="primary" onClick={accept}>Restart now</button>
      <button type="button" className="outlined" ref={keep} onClick={dismiss}>Not now</button>
    </div>
  </div>
}

function effectText(effect: RestartEffect): string {
  switch (effect.kind) {
    case "session": {
      const tab = `${effect.name} in ${folderName(effect.folder)}`
      return effect.agent ? `Restarting ends ${tab} and whatever it is doing.` : `Restarting closes ${tab}.`
    }
    case "starting": return `The start of ${TOOL_LABEL[effect.agent]} is cancelled.`
    case "routine": return `Restarting stops ${effect.name}. What it saved stays, and its next time still runs.`
    case "changes": return effect.count === 1 ? "The console’s list of one change goes away. The change stays saved." : `The console’s list of ${effect.count} changes goes away. The changes stay saved.`
    case "agentUpdate": return `${TOOL_LABEL[effect.agent]} is updating itself. That goes on, but it can look missing until it is done.`
    case "videoTools": return "The download of video editing is cancelled."
    case "export": return `The export of ${effect.name} is cancelled.`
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
