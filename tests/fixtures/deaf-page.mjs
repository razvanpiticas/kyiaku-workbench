// Runs in Workbench before its own code. The first pages of a window get no input, as many as DEAF_PAGES says. Chromium can
// lose the way into a page's process while that starts, and then nothing but a new page reacts.
import { app } from "electron"

app.on("web-contents-created", (_event, contents) => {
  let pages = 0
  contents.on("did-navigate", () => { pages += 1 })
  contents.on("before-mouse-event", event => { if (pages <= Number(process.env["DEAF_PAGES"])) event.preventDefault() })
})
