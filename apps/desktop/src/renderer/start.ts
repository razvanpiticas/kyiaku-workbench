import { DEFAULT_PROFILE_ID, type Agent, type Failure } from "@workbench/contracts"
import { useState } from "react"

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
  const [pending, setPending] = useState<Agent>()
  const [refusal, setRefusal] = useState<Failure>()
  const request = async (agent: Agent) => {
    setPending(agent)
    setRefusal(undefined)
    try {
      const result = await window.workbench.start({ agent, profileId: DEFAULT_PROFILE_ID })
      if (result.ok) started()
      else if (result.error.code !== "cancelled") setRefusal(result.error)
    } finally {
      setPending(undefined)
    }
  }
  return {
    pending,
    refusal,
    start: agent => void request(agent),
    cancel: () => void window.workbench.cancelStart(),
    dismiss: () => setRefusal(undefined),
  }
}
