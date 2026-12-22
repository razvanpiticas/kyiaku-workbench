// Runs in Workbench before its own code. Its look for due routines goes on until the file that CHECK_ENDS names is there, so
// that a Workbench without a window lives long enough for a test to meet it.
import { existsSync } from "node:fs"
import files from "node:fs/promises"
import { syncBuiltinESMExports } from "node:module"

const { rm } = files
files.rm = async (path, options) => {
  while (String(path).endsWith("wake.json") && !existsSync(process.env["CHECK_ENDS"])) await new Promise(resolve => setTimeout(resolve, 50))
  return rm(path, options)
}
syncBuiltinESMExports()
