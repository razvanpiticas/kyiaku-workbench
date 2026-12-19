import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { Profile } from "@workbench/contracts"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { GrantStore, type Vault } from "./grant-store.ts"

const claude: Profile = { agent: "claude-code", profileId: "default" }
const codex: Profile = { agent: "codex", profileId: "default" }
const grant = { refreshToken: "secret-token", account: "member@example.test" }

/** Turns the bytes around, which is enough to see whether anything was written as it is. */
const vault: Vault = {
  available: () => Promise.resolve(true),
  protect: text => Promise.resolve(Uint8Array.from(Buffer.from(text), byte => byte ^ 255)),
  reveal: bytes => Promise.resolve(Buffer.from(bytes.map(byte => byte ^ 255)).toString("utf8")),
}

let folder: string
beforeEach(async () => { folder = await mkdtemp(join(tmpdir(), "grants-")) })
afterEach(() => rm(folder, { recursive: true, force: true }))

test("each agent and product keeps its own protected grant", async () => {
  const store = new GrantStore(join(folder, "access"), vault, vi.fn())
  expect(await store.read(claude, "mentat")).toBeUndefined()
  await store.write(claude, "mentat", grant)
  expect(await store.read(claude, "mentat")).toEqual(grant)
  expect(await store.read(codex, "mentat")).toBeUndefined()
  expect(await store.read(claude, "fuseki")).toBeUndefined()

  const files = await readdir(join(folder, "access"))
  expect(files).toHaveLength(1)
  expect(await readFile(join(folder, "access", files[0] ?? ""), "utf8")).not.toContain("secret-token")
  await store.remove(codex, "mentat")
  expect(await store.read(claude, "mentat")).toEqual(grant)
  await store.remove(claude, "mentat")
  expect(await store.read(claude, "mentat")).toBeUndefined()
})

test("a damaged grant counts as none and can be replaced", async () => {
  const unreadable = vi.fn()
  const store = new GrantStore(folder, vault, unreadable)
  await store.write(claude, "mentat", grant)
  await writeFile(join(folder, (await readdir(folder))[0] ?? ""), "damaged")
  expect(await store.read(claude, "mentat")).toBeUndefined()
  expect(unreadable).toHaveBeenCalledOnce()
  await store.write(claude, "mentat", grant)
  expect(await store.read(claude, "mentat")).toEqual(grant)
})
