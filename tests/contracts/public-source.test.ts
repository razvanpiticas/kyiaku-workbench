import { execFile } from "node:child_process"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { promisify } from "node:util"

import { expect, test } from "vitest"

const ROOT = join(import.meta.dirname, "..", "..")
/** Names of the World scanner's own tools and files. Mentat tells them to its administrators' agents alone, and this repository is public. */
const PRIVATE = /world[-_]scan|scan_session/i
const THIS_FILE = "tests/contracts/public-source.test.ts"

test("nothing here names how the World scanner works: an agent reads that from Mentat with its administrator's sign-in", async () => {
  // Also what isn't committed yet, but nothing that git leaves out. The documents only name files of Mentat's own repository.
  const { stdout } = await promisify(execFile)("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ":!.docs"], { cwd: ROOT, maxBuffer: 16 * 1024 * 1024 })
  const files = [...new Set(stdout.split("\0"))].filter(file => file !== "" && file !== THIS_FILE)
  expect(files.length).toBeGreaterThan(200)
  const naming = await Promise.all(files.map(async file => {
    // A file that was deleted and not staged is still listed.
    const text = await readFile(join(ROOT, file), "latin1").catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return ""; throw error })
    return PRIVATE.test(file) || PRIVATE.test(text) ? [file] : []
  }))
  expect(naming.flat()).toEqual([])
})
