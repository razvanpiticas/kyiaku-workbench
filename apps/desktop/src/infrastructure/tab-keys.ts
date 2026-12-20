import { TAB_KEY, type TabKey } from "@workbench/contracts"
import type { Input, WebContents } from "electron"

/**
 * The keys of Windows Terminal, and of any terminal on macOS. Neither agent has a use for them, and a shell can't tell them
 * from the same key without Shift.
 */
export function onTabKey(contents: WebContents, hear: (key: TabKey) => void): void {
  contents.on("before-input-event", (event, input) => {
    const key = tabKeyOf(input)
    if (key === undefined) return
    event.preventDefault()
    if (input.type === "keyDown") hear(key)
  })
}

export function tabKeyOf({ key, control, shift, alt, meta }: Pick<Input, "key" | "control" | "shift" | "alt" | "meta">): TabKey | undefined {
  if (alt) return undefined
  if (key === "Tab") {
    if (!control || meta) return undefined
    return shift ? TAB_KEY.previous : TAB_KEY.next
  }
  const apple = process.platform === "darwin"
  if (apple ? !meta || control || shift : !control || !shift || meta) return undefined
  switch (key.toLowerCase()) {
    case "t": return TAB_KEY.new
    case "w": return TAB_KEY.close
    default: return undefined
  }
}
