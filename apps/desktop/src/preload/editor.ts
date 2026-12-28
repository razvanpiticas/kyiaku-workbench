import { EDITOR_CHANNEL, EDITOR_GLOBAL, EDITOR_LINK_VERSION, EDITOR_ORIGIN_SWITCH, PROGRAM_SWITCH, type DroppedFile, type KyiakuEditor } from "@workbench/contracts/editor-wire"
import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from "electron"

import { handOnPort } from "./program.ts"

/** Passes text only. The main process reads every question, and asks again who is asking. */
const editor: KyiakuEditor = {
  version: EDITOR_LINK_VERSION,
  // Whether the founder has just pressed something is asked here, where no script of the page can answer for the browser.
  ask: question => ipcRenderer.invoke(EDITOR_CHANNEL.ask, question, navigator.userActivation.isActive),
  hear: listener => {
    const receive = (_event: IpcRendererEvent, message: string) => listener(message)
    ipcRenderer.on(EDITOR_CHANNEL.event, receive)
    return () => { ipcRenderer.off(EDITOR_CHANNEL.event, receive) }
  },
  // A path is read off a file that somebody really dropped. The page never sees it, and one that it made up has none.
  takeDropped: (files, use) => ipcRenderer.invoke(EDITOR_CHANNEL.drop, files.map((file): DroppedFile => ({ name: file.name, path: webUtils.getPathForFile(file) })), use),
}

// The view also shows the product's sign-in, which is another origin and gets nothing.
if (process.argv.includes(`${EDITOR_ORIGIN_SWITCH}=${location.origin}`)) {
  contextBridge.exposeInMainWorld(EDITOR_GLOBAL, editor)
  // The bridge can't carry a port. The page's own window can, and only a page of the same origin hears it.
  ipcRenderer.on(EDITOR_CHANNEL.port, ({ ports }, about: object) => { window.postMessage(about, location.origin, ports) })
}

// The window in which a program runs gets one port, and none of the above.
if (process.argv.includes(PROGRAM_SWITCH)) handOnPort()
