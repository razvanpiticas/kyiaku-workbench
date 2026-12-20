import type { Agent, Failure, OpenTab } from "@workbench/contracts"
import { useRef, useState } from "react"

/** The member's request for a new tab, from any screen. */
export interface Opening {
  /** The agent that is checked before its tab opens. */
  readonly pending: Agent | undefined
  /** Why the last request opened nothing. */
  readonly refusal: Failure | undefined
  readonly open: (tab: OpenTab) => void
  readonly cancel: () => void
  /** Forgets the refusal once the member moved on. */
  readonly dismiss: () => void
}

export function useOpening(opened: () => void): Opening {
  /** Agents that are still checked, in the order they were asked for. */
  const [checked, setChecked] = useState<readonly { readonly id: number, readonly agent: Agent }[]>([])
  const last = useRef(0)
  const [refusal, setRefusal] = useState<Failure>()
  const request = async (tab: OpenTab) => {
    const id = ++last.current
    const { agent } = tab
    if (agent) setChecked(requests => [...requests, { id, agent }])
    setRefusal(undefined)
    try {
      const result = await window.workbench.openTab(tab)
      if (result.ok) opened()
      else if (result.error.code !== "cancelled") setRefusal(result.error)
    } finally {
      setChecked(requests => requests.filter(request => request.id !== id))
    }
  }
  return {
    pending: checked[0]?.agent,
    refusal,
    open: tab => void request(tab),
    cancel: () => void window.workbench.cancelStart(),
    dismiss: () => setRefusal(undefined),
  }
}
