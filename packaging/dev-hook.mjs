// Runs in Workbench before its own code, only under `pnpm dev`, which names it on Electron's command line. It takes the dev
// runner's orders over a local connection, because Electron's main process gets no input on Windows: "reload" loads the
// window's page again after a change of the preload, "quit" leaves the way a member does, so the runner can start the new
// main process. The released program has none of this.
import { createRequire } from "node:module"
import { connect } from "node:net"

import { app, BrowserWindow } from "electron"

const world = process.env["WORKBENCH_DEV_WORLD_HOOK"]
// Loaded at once, so the fakes answer before Workbench opens its first page.
if (world !== undefined) createRequire(import.meta.url)(world)

app.on("browser-window-created", (_event, window) => {
  window.webContents.on("did-finish-load", () => console.log(`[dev] page loaded ${Math.round(performance.now())} ms after start`))
})

const sessions = new Set()
app.on("session-created", session => sessions.add(session))

/**
 * Leaves the way a member does, so Workbench ends its agents, shells and checks. Chromium's own ending after that can
 * take many seconds, so once the sites' storage is written the runner ends the rest of the program.
 */
function leave() {
  const asked = performance.now()
  app.once("will-quit", () => {
    const flushed = [...sessions].flatMap(session => [session.cookies.flushStore(), Promise.resolve(session.flushStorageData())])
    void Promise.allSettled(flushed).then(() => {
      console.log(`[dev] Workbench let go of its work in ${Math.round(performance.now() - asked)} ms`)
      runner.write("released\n")
    })
  })
  app.quit()
}

let rest = ""
const runner = connect(Number(process.env["WORKBENCH_DEV_CONTROL"]), "127.0.0.1")
runner.setEncoding("utf8")
runner.write(`hello ${process.pid}\n`)
runner.on("data", chunk => {
  rest += chunk
  const lines = rest.split("\n")
  rest = lines.pop() ?? ""
  for (const line of lines.map(text => text.trim())) {
    if (line === "reload") for (const window of BrowserWindow.getAllWindows()) window.webContents.reloadIgnoringCache()
    if (line === "quit") leave()
  }
})
// The runner is gone, so nobody would restart or end this copy.
runner.on("close", () => app.quit())
runner.on("error", () => undefined)
