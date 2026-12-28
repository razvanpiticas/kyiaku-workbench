import { PROGRAM_CHANNEL } from "@workbench/contracts/editor-wire"
import { ipcRenderer } from "electron"

/** Hands the one port of a program's window to its document, and nothing else. It comes before any program does. */
export function handOnPort(): void {
  ipcRenderer.once(PROGRAM_CHANNEL, ({ ports }) => { window.postMessage("program", location.origin, ports) })
}
