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
  await app.evaluate(({ ipcMain }, open) => {
    const accepted: unknown[] = []
    Object.assign(globalThis, { accepted })
    ipcMain.removeHandler("workbench:restart")
    ipcMain.handle("workbench:restart", (_event, agreed: unknown[]) => {
      accepted.push(agreed)
      return agreed.length === open.length && !open.some(({ kind }) => kind === "deleting") ? [] : open
    })
  }, effects)
  return () => app.evaluate(() => (globalThis as unknown as { accepted: RestartEffect[][] }).accepted)
}
