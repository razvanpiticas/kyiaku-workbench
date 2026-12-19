import { useEffect, useRef } from "react"

import { terminalViews } from "./terminal-views.ts"

/** Shows a running program. Leaving the screen keeps it running. */
export function Terminal({ id, label }: { id: string, label: string }) {
  const pane = useRef<HTMLDivElement>(null)
  useEffect(() => pane.current ? terminalViews.show(id, pane.current) : undefined, [id])
  return <div className="terminal-pane" role="region" aria-label={label} ref={pane} />
}
