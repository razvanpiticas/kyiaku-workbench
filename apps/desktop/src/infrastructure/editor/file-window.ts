import { dialog, type BrowserWindow } from "electron"

import { RECORDING_ENDINGS } from "../../application/editor/local-files.ts"

/** Opens the computer's own window for choosing a video. Nothing when it was closed. */
export async function chooseVideo(window: BrowserWindow, title: string): Promise<string | undefined> {
  const { filePaths: [path] } = await dialog.showOpenDialog(window, {
    title,
    properties: ["openFile"],
    // A file that isn't found under "Videos" is looked for under the other, and Benevox says why it can't be used.
    filters: [{ name: "Videos", extensions: [...RECORDING_ENDINGS] }, { name: "All files", extensions: ["*"] }],
  })
  return path
}

/** Opens the computer's own window for choosing a folder. Nothing when it was closed. */
export async function chooseFolder(window: BrowserWindow, title: string): Promise<string | undefined> {
  const { filePaths: [path] } = await dialog.showOpenDialog(window, { title, properties: ["openDirectory", "createDirectory"] })
  return path
}
