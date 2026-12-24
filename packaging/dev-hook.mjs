// Runs in Workbench before its own code, only under `pnpm dev`, which names it on Electron's command line. It takes the dev
// runner's orders over a local connection, because Electron's main process gets no input on Windows: "reload" loads the
// window's page again after a change of its preload, "reload-sites" the sites after a change of theirs, "quit" leaves the way a member does, so the runner can start the new
// main process. The released program has none of this.
import { createRequire } from "node:module"
import { connect } from "node:net"

import { app, BrowserWindow, webContents } from "electron"

// Loaded at once, so that the fakes answer before Workbench opens its first page, and the video tools before it reads their list.
for (const hook of [process.env["WORKBENCH_DEV_WORLD_HOOK"], process.env["WORKBENCH_DEV_VIDEO_TOOLS_HOOK"]]) {
  if (hook !== undefined) createRequire(import.meta.url)(hook)
}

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
    if (line === "reload-sites") {
      const pages = new Set(BrowserWindow.getAllWindows().map(window => window.webContents))
      for (const contents of webContents.getAllWebContents()) if (!pages.has(contents)) contents.reload()
    }
    if (line === "quit") leave()
  }
})
// The runner is gone, so nobody would restart or end this copy.
runner.on("close", () => app.quit())
runner.on("error", () => undefined)
