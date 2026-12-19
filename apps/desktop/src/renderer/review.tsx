import { useEffect, useRef, type ReactNode } from "react"

interface ReviewProps {
  /** Unique on the page. */
  readonly id: string
  readonly question: string
  readonly close: () => void
  readonly children: ReactNode
}

/** Something the member decides before it happens. It takes the keyboard, and Escape closes it. */
export function Review({ id, question, close, children }: ReviewProps) {
  const panel = useRef<HTMLElement>(null)
  useEffect(() => panel.current?.focus(), [])
  return <section
    className="review"
    ref={panel}
    tabIndex={-1}
    aria-labelledby={id}
    onKeyDown={event => {
      if (event.key !== "Escape") return
      // The same key press must not leave full screen as well.
      event.preventDefault()
      close()
    }}
  >
    <h3 id={id}>{question}</h3>
    {children}
  </section>
}
