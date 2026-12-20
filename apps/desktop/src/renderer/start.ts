import { DEFAULT_PROFILE_ID, type Agent, type Failure } from "@workbench/contracts"
import { useRef, useState } from "react"

/** The member's request to start an agent, from any screen. */
export interface Starting {
  /** The agent being checked and started. */
  readonly pending: Agent | undefined
  /** Why the last request started nothing. */
  readonly refusal: Failure | undefined
  readonly start: (agent: Agent) => void
  readonly cancel: () => void
  /** Forgets the refusal once the member moved on. */
  readonly dismiss: () => void
}

export function useStarting(started: () => void): Starting {
  /** Requests without an answer, in their order. The host refuses a second agent, so the first one is what starts. */
  const [open, setOpen] = useState<readonly { readonly id: number, readonly agent: Agent }[]>([])
  const last = useRef(0)
  const [refusal, setRefusal] = useState<Failure>()
  const request = async (agent: Agent) => {
    const id = ++last.current
    setOpen(requests => [...requests, { id, agent }])
    setRefusal(undefined)
    try {
      const result = await window.workbench.start({ agent, profileId: DEFAULT_PROFILE_ID })
      // A start that ended also ends what it stood in the way of, so an older refusal goes in any case.
      setRefusal(result.ok || result.error.code === "cancelled" ? undefined : result.error)
      if (result.ok) started()
    } finally {
      setOpen(requests => requests.filter(request => request.id !== id))
    }
  }
  return {
    pending: open[0]?.agent,
    refusal,
    start: agent => void request(agent),
    cancel: () => void window.workbench.cancelStart(),
    dismiss: () => setRefusal(undefined),
  }
}
