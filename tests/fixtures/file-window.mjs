// Runs in Workbench before its own code, in a dev Workbench or a test that names it as its hook. The computer's own window for
// choosing a file can't be pressed from outside, so this answers for it: with the path that stands in the file named by
// WORKBENCH_FILE_WINDOW, or as if the window was closed when "closed" stands there. While that file is empty or missing,
// the real window opens. The released program has none of this.
import { readFile } from "node:fs/promises"

import { dialog } from "electron"

const answer = process.env["WORKBENCH_FILE_WINDOW"]
const showOpenDialog = dialog.showOpenDialog.bind(dialog)

dialog.showOpenDialog = async (...asked) => {
  const next = answer === undefined ? "" : (await readFile(answer, "utf8").catch(() => "")).trim()
  if (next === "") return showOpenDialog(...asked)
  return next === "closed" ? { canceled: true, filePaths: [] } : { canceled: false, filePaths: [next] }
}
