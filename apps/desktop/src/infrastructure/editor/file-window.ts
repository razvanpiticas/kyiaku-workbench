import type { FileUse } from "@workbench/contracts"
import { dialog, type BrowserWindow } from "electron"

import { FILE_KINDS, KINDS_FOR } from "../../application/editor/file-kinds.ts"

/** What the computer calls the files that can be chosen for each use. */
const NAMES: Readonly<Record<FileUse, string>> = { Camera: "Videos", PictureOrClip: "Pictures and videos", Music: "Music", ShortSound: "Sounds", Voice: "Voice files", SceneFile: "Scene files" }

/** Opens the computer's own window for choosing a file. Nothing when it was closed. */
export async function chooseFile(window: BrowserWindow, title: string, use: FileUse): Promise<string | undefined> {
  const { filePaths: [path] } = await dialog.showOpenDialog(window, {
    title,
    properties: ["openFile"],
    // A file that isn't found under the first name is looked for under the other, and Benevox says why it can't be used.
    filters: use === "SceneFile" ? [{ name: NAMES[use], extensions: ["*"] }] : [{ name: NAMES[use], extensions: KINDS_FOR[use].flatMap(kind => [...FILE_KINDS[kind].endings]) }, { name: "All files", extensions: ["*"] }],
  })
  return path
}

/** Opens the computer's own window for choosing a folder. Nothing when it was closed. */
export async function chooseFolder(window: BrowserWindow, title: string): Promise<string | undefined> {
  const { filePaths: [path] } = await dialog.showOpenDialog(window, { title, properties: ["openDirectory", "createDirectory"] })
  return path
}
