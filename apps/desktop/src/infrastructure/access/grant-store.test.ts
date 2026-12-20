import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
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
  state: () => Promise.resolve("ready"),
  isProtected: bytes => Buffer.from(bytes).toString("utf8", 0, 3) !== "v10",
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

test("a grant that anyone could read is removed at the start, and the protected ones stay", async () => {
  const unreadable = vi.fn()
  const store = new GrantStore(folder, vault, unreadable)
  await store.write(claude, "mentat", grant)
  const [file = ""] = await readdir(folder)
  await writeFile(join(folder, file.replace("mentat", "fuseki")), `v10${JSON.stringify(grant)}`)
  // A write that was cut off leaves its draft.
  await writeFile(join(folder, "draft"), "v10secret")
  await store.removeUnprotected()
  expect(await readdir(folder)).toEqual([file])
  expect(await store.read(claude, "mentat")).toEqual(grant)
  expect(unreadable).toHaveBeenCalledTimes(2)
  await new GrantStore(join(folder, "never"), vault, unreadable).removeUnprotected()
  expect(unreadable).toHaveBeenCalledTimes(2)
  // A folder that can't be listed doesn't keep Workbench from starting.
  await new GrantStore(join(folder, file), vault, unreadable).removeUnprotected()
  expect(unreadable).toHaveBeenCalledTimes(3)
})

test("a grant that anyone could read is never used, not even when the start couldn't remove it", async () => {
  const store = new GrantStore(folder, vault, vi.fn())
  await mkdir(join(folder, "a folder"))
  await store.removeUnprotected()
  await store.write(claude, "mentat", grant)
  const file = join(folder, (await readdir(folder)).find(name => name.includes("mentat")) ?? "")
  await writeFile(file, `v10${JSON.stringify(grant)}`)
  expect(await store.read(claude, "mentat")).toBeUndefined()
  await expect(readFile(file)).rejects.toThrow("ENOENT")
})

test.each(["missing", "locked"] as const)("a grant behind a %s keyring is named as such and stays, and one that was never given is none", async state => {
  await new GrantStore(folder, vault, vi.fn()).write(claude, "mentat", grant)
  const unreadable = vi.fn()
  const closed = new GrantStore(folder, { ...vault, state: () => Promise.resolve(state), reveal: () => Promise.reject(new Error("no key")) }, unreadable)
  await expect(closed.read(claude, "mentat")).rejects.toMatchObject({ name: "VaultClosed", failure: { code: "unsupported", reason: expect.stringContaining("keyring") } })
  expect(unreadable).toHaveBeenCalledOnce()
  expect(await closed.read(claude, "fuseki")).toBeUndefined()
  // The next start, with the keyring open, has it again.
  expect(await new GrantStore(folder, vault, vi.fn()).read(claude, "mentat")).toEqual(grant)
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
