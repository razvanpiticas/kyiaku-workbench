import { createRequire } from "node:module"

/**
 * Electron unpacks itself at its first start. Workers side by side would all unpack it into the same folder at once and
 * fail, so the run does it once before any of them starts.
 */
export default function electronReady(): void {
  createRequire(import.meta.url)("electron")
}
