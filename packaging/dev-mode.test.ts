import { mkdtemp, readdir, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { build } from "vite"
import { afterAll, beforeAll, expect, test } from "vitest"

import { EDITOR_PRELOAD, page, program } from "./bundles.ts"

/** What only `pnpm dev` may put into a program: the development server, its page, the runner's hooks and the local Benevox. */
const DEV_ONLY = [
  "WORKBENCH_DEV_SERVER", "serveDevPage", "isn't on this computer", "WORKBENCH_DEV_CONTROL", "WORKBENCH_DEV_WORLD", "dev-hook", "dev-world",
  "WORKBENCH_DEV_BENEVOX", "localhost:3302", "localhost:5673", "localhost:5280",
]

let folder: string

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "workbench-dev-mode-"))
  await build(page(join(folder, "release")))
  for (const mode of ["release", "dev"] as const) {
    await build(program("main.ts", "main", "es", mode, join(folder, mode)))
    await build(program("preload/index.ts", "preload", "cjs", mode, join(folder, mode)))
    await build(program(EDITOR_PRELOAD.entry, EDITOR_PRELOAD.folder, "cjs", mode, join(folder, mode)))
  }
}, 240_000)
afterAll(() => rm(folder, { recursive: true, force: true }))

/** Every file a build wrote, as one text. */
async function textOf(made: string): Promise<string> {
  const files = await readdir(made, { recursive: true, withFileTypes: true })
  const texts = await Promise.all(files.filter(file => file.isFile()).map(file => readFile(join(file.parentPath, file.name), "utf8")))
  return texts.join("\n")
}

test("the released program has none of the dev mode", async () => {
  const released = await textOf(join(folder, "release"))
  for (const text of DEV_ONLY) expect(released, text).not.toContain(text)
  // No development server, and nothing that hears about changes to the page.
  for (const text of ["@vite/client", "@react-refresh", "/@fs/", "__vite"]) expect(released, text).not.toContain(text)
  // The refusal of remote control stays in, and nothing opens it.
  expect(released).toContain("remote-debugging-port")
  expect(released).not.toMatch(/appendSwitch\(\s*["']remote-debugging/)
})

test("the program built by pnpm dev has the dev page and the local Benevox, so the test above can see it", async () => {
  const dev = await textOf(join(folder, "dev", "main"))
  for (const text of ["WORKBENCH_DEV_SERVER", "serveDevPage", "WORKBENCH_DEV_BENEVOX", "localhost:3302"]) expect(dev).toContain(text)
})
