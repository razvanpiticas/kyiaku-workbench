import type { HostEvent, RestartEffect, UpdateEvent } from "@workbench/contracts"
import type { ElectronApplication } from "@playwright/test"

/** Tells the window something in place of the host. */
export async function send(app: ElectronApplication, event: HostEvent): Promise<void> {
  await app.evaluate(({ BrowserWindow }, message) => BrowserWindow.getAllWindows()[0]?.webContents.send("workbench:event", message), event)
}

/** Only a packaged Workbench updates itself, so other tests send the host's messages. tests/native/update.spec.ts has the real ones. */
export function tell(app: ElectronApplication, update: UpdateEvent["update"]): Promise<void> {
  return send(app, { type: "update", version: "0.1.0", ...(update && { update }) })
}

/** Answers the window's wish to restart in place of the host, and records what the member accepted. */
export async function answerRestart(app: ElectronApplication, effects: readonly RestartEffect[]): Promise<() => Promise<RestartEffect[][]>> {
  await app.evaluate(({ BrowserWindow }, open) => {
    const [window] = BrowserWindow.getAllWindows()
    if (!window) throw new Error("There is no window")
    const { ipc } = window.webContents
    const accepted: unknown[] = []
    Object.assign(globalThis, { accepted })
    ipc.removeHandler("workbench:restart")
    ipc.handle("workbench:restart", (_event, agreed: unknown[]) => {
      accepted.push(agreed)
      return agreed.length === open.length ? [] : open
    })
  }, effects)
  return () => app.evaluate(() => (globalThis as unknown as { accepted: RestartEffect[][] }).accepted)
}

/** Keeps the host's messages on their way to the window until the returned function runs. Then they arrive in their order. */
export async function holdMessages(app: ElectronApplication): Promise<() => Promise<void>> {
  await app.evaluate(({ BrowserWindow }) => {
    const contents = BrowserWindow.getAllWindows()[0]?.webContents
    if (!contents) throw new Error("There is no window")
    const send = contents.send.bind(contents)
    const waiting: Parameters<typeof send>[] = []
    contents.send = (...message) => { waiting.push(message) }
    Object.assign(globalThis, { deliver: () => {
      contents.send = send
      for (const message of waiting) send(...message)
    } })
  })
  return () => app.evaluate(() => (globalThis as unknown as { deliver: () => void }).deliver())
}
