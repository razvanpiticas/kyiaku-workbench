import type { Trace } from "@workbench/contracts"
import { useLayoutEffect, useRef, type RefObject } from "react"

import { drawConnector } from "./connector.ts"

interface ThreadProps {
  readonly trace: Trace
  readonly source: RefObject<HTMLSpanElement | null>
  readonly pane: RefObject<HTMLDivElement | null>
}

/** The line from the record's title in the console to the edge of the website, where the website's own part goes on. */
export function Thread({ trace: { operationId, middle }, source, pane }: ThreadProps) {
  const line = useRef<SVGPathElement>(null)
  const height = useRef(middle)
  const connector = useRef<ReturnType<typeof drawConnector>>(undefined)
  useLayoutEffect(() => {
    height.current = middle
    connector.current?.update()
  }, [middle])
  useLayoutEffect(() => {
    const [path, title, site] = [line.current, source.current, pane.current]
    const list = title?.closest("ol")
    if (!path || !title || !site || !list) return
    const drawn = connector.current = drawConnector({
      line: path, title, start: title.closest("button") ?? title, list, pane: site, middle: () => height.current, onVisible: visible => void window.workbench.join(visible),
    })
    return () => {
      connector.current = undefined
      drawn.stop()
    }
  }, [operationId, source, pane])
  return <svg className="thread" aria-hidden="true"><path ref={line} /></svg>
}
