import { beforeEach, afterEach, expect, test, vi } from "vitest"

import { systemVault } from "./system-vault.ts"

/** What Electron answers on each computer. `tag` is how it marks the key it used. */
const electron = vi.hoisted(() => ({ available: true, backend: "gnome_libsecret", tag: "v11" }))
vi.mock("electron", () => ({
  safeStorage: {
    isAsyncEncryptionAvailable: () => Promise.resolve(electron.available),
    getSelectedStorageBackend: () => electron.backend,
    encryptStringAsync: (text: string) => Promise.resolve(Buffer.from(electron.tag + text)),
    decryptStringAsync: (bytes: Buffer) => Promise.resolve({ result: bytes.subarray(3).toString(), shouldReEncrypt: false }),
  },
}))

const platform = process.platform
const on = (system: NodeJS.Platform) => Object.defineProperty(process, "platform", { value: system })
beforeEach(() => {
  Object.assign(electron, { available: true, backend: "gnome_libsecret", tag: "v11" })
  on("linux")
})
afterEach(() => on(platform))

test("an open keyring protects a secret", async () => {
  expect(await systemVault.state()).toBe("ready")
  const bytes = await systemVault.protect("secret")
  expect(systemVault.isProtected(bytes)).toBe(true)
  expect(await systemVault.reveal(bytes)).toBe("secret")
})

test("a locked keyring protects nothing, although Electron says that it does", async () => {
  // This mark stands for a key that is the same on every computer.
  electron.tag = "v10"
  expect(await systemVault.state()).toBe("locked")
  await expect(systemVault.protect("secret")).rejects.toThrow("protect")
  expect(systemVault.isProtected(Buffer.from("v10secret"))).toBe(false)
})

test("without a keyring there is no protection", async () => {
  electron.backend = "basic_text"
  expect(await systemVault.state()).toBe("missing")
  electron.available = false
  on("win32")
  expect(await systemVault.state()).toBe("missing")
})

test("Windows and macOS use the same mark for a key of the member's own account", async () => {
  electron.tag = "v10"
  for (const system of ["win32", "darwin"] as const) {
    on(system)
    expect(await systemVault.state()).toBe("ready")
    expect(systemVault.isProtected(await systemVault.protect("secret"))).toBe(true)
  }
})
