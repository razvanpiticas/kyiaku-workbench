import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { expect, test } from "vitest"

import { PARTS_VERSION } from "./parts-version.ts"

/** Where a part is made: its pictures from what the page sends, and before that from the copy of a recording that no page can read, and its sound. */
const MAKERS = ["stretch-intake.ts", "copies.ts", "sound-part.ts"]
/** Types make nothing. */
const IMPORTS = /^import (?!type )[^"]*"\.\/([^"]+)"$/gm

async function digestOf(entries: readonly string[]): Promise<string> {
  const read = new Map<string, string>()
  for (const left = [...entries]; left.length > 0;) {
    const name = left.pop() ?? ""
    if (read.has(name)) continue
    // Git gives the same file other line ends on another system.
    const text = (await readFile(join(import.meta.dirname, name), "utf8")).replaceAll("\r\n", "\n")
    read.set(name, text)
    left.push(...[...text.matchAll(IMPORTS)].flatMap(([, imported]) => imported === undefined ? [] : [imported]))
  }
  const hash = createHash("sha256")
  for (const [name, text] of [...read].toSorted(([one], [other]) => one < other ? -1 : 1)) hash.update(`${name}\n${text}\n`)
  return hash.digest("hex")
}

test("the version of the kept parts is that of the files that make them", async () => {
  expect(PARTS_VERSION, "Something that makes the parts of a video changed, so the version in parts-version.ts has to be this new one").toBe(await digestOf(MAKERS))
})
