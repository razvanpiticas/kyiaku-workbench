import { TAB_KEY, type Session, type TabKey } from "@workbench/contracts"
import { useState } from "react"

import { terminalViews } from "./terminal-views.ts"

/** The tabs of the console, and what the member is about to do with them. */
export interface Tabs {
  /** The list for a new tab is open. */
  readonly adding: boolean
  readonly setAdding: (adding: boolean) => void
  /** The tab whose agent is still at work, while the member is asked about closing it. */
  readonly closing: Session | undefined
  readonly select: (session: string) => void
  /** Closes at once, unless an agent is at work there. */
  readonly close: (session: Session) => void
  readonly confirm: () => void
  readonly keep: () => void
}

/** `goThere` shows the console, for keys that were pressed on another screen. */
export function useTabs(sessions: readonly Session[], active: string | undefined, goThere: () => void): { tabs: Tabs, hear: (key: TabKey) => void } {
  const [adding, setAdding] = useState(false)
  const [asked, setAsked] = useState<string>()
  const closing = sessions.find(({ id, agent }) => id === asked && agent !== undefined)
  const select = (id: string) => {
    setAsked(undefined)
    if (id === active) terminalViews.focus(id)
    else void window.workbench.selectTab(id)
  }
  const end = (id: string) => {
    setAsked(undefined)
    void window.workbench.closeTab(id)
  }
  const close = ({ id, agent }: Session) => {
    if (!agent || terminalViews.isAtRest(id)) return end(id)
    if (id !== active) select(id)
    setAsked(id)
  }
  const step = (by: number) => {
    const at = sessions.findIndex(({ id }) => id === active)
    const next = sessions.at((at + by) % sessions.length)
    if (next && next.id !== active) select(next.id)
  }
  const hear = (key: TabKey) => {
    goThere()
    setAdding(key === TAB_KEY.new)
    const current = sessions.find(({ id }) => id === active)
    if (key === TAB_KEY.next) step(1)
    else if (key === TAB_KEY.previous) step(-1)
    else if (key === TAB_KEY.close && current) close(current)
  }
  return {
    hear,
    tabs: {
      adding, setAdding, closing, select, close,
      confirm: () => { if (closing) end(closing.id) },
      keep: () => {
        setAsked(undefined)
        if (active !== undefined) terminalViews.focus(active)
      },
    },
  }
}
