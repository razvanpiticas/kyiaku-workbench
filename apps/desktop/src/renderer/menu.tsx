import { useEffect, useRef, useState, type ReactNode } from "react"

interface MenuProps {
  readonly label: string
  readonly trigger: ReactNode
  /** The side of the button the list lines up with. */
  readonly side: "start" | "end"
  readonly children: ReactNode
}

/** A button with a short list below it. A choice, Escape or a click elsewhere closes the list. */
export function Menu({ label, trigger, side, children }: MenuProps) {
  const [open, setOpen] = useState(false)
  const menu = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    const dismiss = () => setOpen(false)
    const outside = (event: Event) => {
      if (event.target instanceof Node && !menu.current?.contains(event.target)) dismiss()
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      // The same key press must not leave full screen as well.
      event.preventDefault()
      button.current?.focus()
      dismiss()
    }
    document.addEventListener("pointerdown", outside)
    document.addEventListener("focusin", outside)
    document.addEventListener("keydown", escape, { capture: true })
    // A website has its own document. Clicking it only takes the focus from this one.
    window.addEventListener("blur", dismiss)
    return () => {
      document.removeEventListener("pointerdown", outside)
      document.removeEventListener("focusin", outside)
      document.removeEventListener("keydown", escape, { capture: true })
      window.removeEventListener("blur", dismiss)
    }
  }, [open])
  return <div className={`dropdown ${side}`} ref={menu}>
    <button type="button" ref={button} title={label} aria-label={label} aria-expanded={open} onClick={() => setOpen(!open)}>{trigger}</button>
    {open && <div className="popup" onClick={() => {
      button.current?.focus()
      setOpen(false)
    }}>{children}</div>}
  </div>
}
