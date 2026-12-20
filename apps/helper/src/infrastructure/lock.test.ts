import { execFile } from "node:child_process"
import { mkdtemp, readdir, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"

import { afterEach, beforeEach, expect, test } from "vitest"

import { takeLock } from "./lock.ts"

const run = promisify(execFile)
let folder: string
let file: string

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "workbench-lock-"))
  file = join(folder, "lock")
})
afterEach(() => rm(folder, { recursive: true, force: true }))

test("a lock writes nothing, so a full disk can't refuse it", async () => {
  const lock = takeLock(file)
  try {
    expect(lock).toBeDefined()
    expect(await readdir(folder)).toEqual(["lock"])
    expect((await stat(file)).size).toBe(0)
  } finally {
    lock?.release()
  }
})

test("another process gets the lock only once it is released", async () => {
  const other = async () => {
    const { stdout } = await run(process.execPath, ["--input-type=module", "-e",
      "const { takeLock } = await import(process.argv[1]); process.stdout.write(String(takeLock(process.argv[2]) !== undefined))",
      new URL("./lock.ts", import.meta.url).href, file])
    return stdout
  }
  const lock = takeLock(file)
  expect(await other()).toBe("false")
  lock?.release()
  expect(await other()).toBe("true")
})
