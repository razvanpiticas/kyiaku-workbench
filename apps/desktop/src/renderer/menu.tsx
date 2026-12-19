import { useEffect, useRef, useState, type ReactNode } from "react"

interface MenuProps {
  readonly name: string
  readonly icon: ReactNode
  readonly children: ReactNode
}

/** A button with a short list below it. A choice, Escape or a click elsewhere closes the list. */
export function Menu({ name, icon, children }: MenuProps) {
  const [open, setOpen] = useState(false)
  const menu = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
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
      trigger.current?.focus()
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
  return <div className="dropdown" ref={menu}>
    <button type="button" ref={trigger} title={name} aria-label={name} aria-expanded={open} onClick={() => setOpen(!open)}>{icon}</button>
    {open && <div className="popup" onClick={() => {
      trigger.current?.focus()
      setOpen(false)
    }}>{children}</div>}
  </div>
}
