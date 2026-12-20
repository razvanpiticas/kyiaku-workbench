/** As long and as near as Windows counts two presses as a double click. */
const DOUBLE_MS = 500
const NEAR_PX = 5

interface Press {
  readonly control: Element | null
  readonly x: number
  readonly y: number
  readonly at: number
}

/**
 * A step can close a question or move the page under the mouse. The second press of a double click belongs to the control
 * of the first one, so it must not press whatever lies there by then. Every press half a second after the first one counts
 * again, and so does one next to a first press that reached no control.
 */
export function ignoreStrayPresses(page: Window): void {
  let last: Press | undefined
  let stray = false
  page.addEventListener("pointerdown", ({ target, clientX: x, clientY: y, timeStamp: at }) => {
    const control = controlOf(target)
    const again = last !== undefined && at - last.at < DOUBLE_MS && Math.abs(x - last.x) <= NEAR_PX && Math.abs(y - last.y) <= NEAR_PX
    stray = again && control !== null && last?.control != null && !isSame(control, last.control)
    if (!stray) last = { control, x, y, at }
  }, { capture: true })
  const stop = (event: MouseEvent) => {
    // The keyboard presses a button without a pointer, and that always counts.
    if (!stray || event.detail === 0) return
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  page.addEventListener("mousedown", stop, { capture: true })
  page.addEventListener("click", stop, { capture: true })
}

/** A button that is drawn again in its own place, such as Reload after another failure, is still the same one. */
function isSame(control: Element, last: Element): boolean {
  return control === last || (!last.isConnected && control.isEqualNode(last))
}

function controlOf(target: EventTarget | null): Element | null {
  return target instanceof Element ? target.closest("button, a, label, input, summary") : null
}
