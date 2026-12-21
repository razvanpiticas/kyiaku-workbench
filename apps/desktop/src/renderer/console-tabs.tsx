import { TOOL_LABEL, type Agent, type Session } from "@workbench/contracts"
import { Asterisk, ChevronLeft, ChevronRight, Hexagon, Plus, SquareTerminal, X } from "lucide-react"
import { useEffect, useRef, useState, type ReactNode } from "react"

import type { News } from "./bridge.ts"
import { folderName } from "./folder.ts"
import { Popover } from "./menu.tsx"
import { outOfView } from "./tab-strip.ts"
import type { Tabs } from "./tabs.ts"
import { useActivity, type Activity } from "./terminal-views.ts"

interface ConsoleTabsProps {
  readonly sessions: readonly Session[]
  readonly active: string | undefined
  readonly home: string
  /** What happened in a tab while another one was on screen. */
  readonly news: ReadonlyMap<string, News>
  /** Tabs whose agent waits for an answer to a question in the console. */
  readonly waiting: ReadonlySet<string>
  readonly tabs: Tabs
  /** The list for a new tab. Without any tab it stands in the console already. */
  readonly children: ReactNode
}

/** One tab for each shell of the console. They look like the tabs of the sites. */
export function ConsoleTabs({ sessions, active, home, news, waiting, tabs, children }: ConsoleTabsProps) {
  const activity = useActivity()
  const list = useRef<HTMLDivElement>(null)
  const [hidden, setHidden] = useState({ before: 0, after: 0 })
  // The tab on screen stays in view when the window or the number of tabs changes.
  useEffect(() => {
    const element = list.current
    if (!element) return
    const bring = () => {
      element.querySelector("[data-active]")?.scrollIntoView({ block: "nearest", inline: "nearest" })
      setHidden(hiddenIn(element))
    }
    const sizes = new ResizeObserver(bring)
    sizes.observe(element)
    bring()
    return () => sizes.disconnect()
  }, [active, sessions.length])
  /** Brings the next tab that is cut off on that side into view. */
  const reveal = (side: "before" | "after") => {
    const all = [...list.current?.querySelectorAll(".session") ?? []]
    const count = hidden[side]
    all[side === "before" ? count - 1 : all.length - count]?.scrollIntoView({ block: "nearest", inline: "nearest" })
  }
  const overflows = hidden.before + hidden.after > 0
  return <>
    {/* Both stay while any tab is cut off, so that scrolling doesn't change the width of the strip. */}
    {overflows && <More side="before" count={hidden.before} onPress={() => reveal("before")} />}
    <div
      className="tabs sessions" role="group" aria-label="Sessions" ref={list}
      onWheel={({ deltaX, deltaY, currentTarget }) => { currentTarget.scrollLeft += deltaX || deltaY }}
      onScroll={({ currentTarget }) => setHidden(hiddenIn(currentTarget))}
    >
      {sessions.map(session => {
        const { id, folder } = session
        const sign = signOf(waiting.has(id) ? "waiting" : activity.get(id), id === active ? undefined : news.get(id))
        const name = `${nameOf(session)} in ${folderName(folder, home)}${sign ? `, ${sign.words}` : ""}`
        return <div
          key={id} className="session" data-active={id === active || undefined}
          onAuxClick={({ button }) => { if (button === 1) tabs.close(session) }}
        >
          <button type="button" title={`${nameOf(session)}\n${folder}${sign ? `\n${sign.words}` : ""}`} aria-label={name} aria-pressed={id === active} onClick={() => tabs.select(id)}>
            <TabMark agent={session.agent?.tool} /><span>{folderName(folder, home)}</span>{sign && <i className={sign.look} />}
          </button>
          <button type="button" className="close" title="Close tab (Ctrl+Shift+W)" aria-label={`Close ${nameOf(session)} in ${folderName(folder, home)}`} onClick={() => tabs.close(session)}><X /></button>
        </div>
      })}
    </div>
    {overflows && <More side="after" count={hidden.after} onPress={() => reveal("after")} />}
    <Popover label="New tab" hint="New tab (Ctrl+Shift+T)" trigger={<Plus />} side="start" open={tabs.adding && sessions.length > 0} setOpen={tabs.setAdding}>{children}</Popover>
  </>
}

/** The tabs that the strip cuts off on each side. */
function hiddenIn(strip: HTMLElement): { readonly before: number, readonly after: number } {
  return outOfView(strip.getBoundingClientRect(), [...strip.querySelectorAll(".session")].map(tab => tab.getBoundingClientRect()))
}

/** Says that tabs are out of view on one side, since the strip shows no scroll bar, and brings the next one in. */
function More({ side, count, onPress }: { side: "before" | "after", count: number, onPress: () => void }) {
  const words = count === 0 ? `No more tabs ${side}` : `${count} more tab${count === 1 ? "" : "s"} ${side}`
  return <button type="button" className={`more ${side}`} title={words} aria-label={words} disabled={count === 0} onClick={onPress}>
    {side === "before" && <ChevronLeft aria-hidden="true" />}
    {/* Its room stays, so that scrolling doesn't change the width of the strip. */}
    <span aria-hidden="true">{count > 0 && count}</span>
    {side === "after" && <ChevronRight aria-hidden="true" />}
  </button>
}

export function nameOf({ agent, shell }: Session): string {
  return agent ? TOOL_LABEL[agent.tool] : shell.label
}

export function TabMark({ agent }: { agent: Agent | undefined }) {
  switch (agent) {
    case "claude-code": return <Asterisk className="claude" aria-hidden="true" />
    case "codex": return <Hexagon className="codex" aria-hidden="true" />
    case undefined: return <SquareTerminal aria-hidden="true" />
  }
}

interface Sign {
  readonly look: "waiting" | "working" | "changed" | "ended"
  readonly words: string
}

/** A question comes first, because the agent does nothing until it is answered. */
function signOf(activity: Activity | undefined, news: News | undefined): Sign | undefined {
  if (activity === "waiting") return { look: "waiting", words: "needs an answer" }
  if (news === "ended") return { look: "ended", words: "ended" }
  if (news === "changed") return { look: "changed", words: "changed something" }
  return activity === "working" ? { look: "working", words: "working" } : undefined
}
