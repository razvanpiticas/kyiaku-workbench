import { safeStorage } from "electron"

import type { Vault } from "./grant-store.ts"

/** Linux without a keyring would only disguise a secret with a key that everyone knows. */
const UNPROTECTED = "basic_text"
/**
 * How Chromium marks on Linux that the key came from the keyring, or from the desktop's own secret service. While the
 * keyring is locked it takes the key that everyone knows instead and tells nobody, so only the mark shows it.
 */
const KEYRING_MARKS = ["v11", "v12"]

export const systemVault: Vault = {
  async state() {
    if (!await safeStorage.isAsyncEncryptionAvailable()) return "missing"
    if (process.platform !== "linux") return "ready"
    if (safeStorage.getSelectedStorageBackend() === UNPROTECTED) return "missing"
    return systemVault.isProtected(await safeStorage.encryptStringAsync("probe")) ? "ready" : "locked"
  },
  async protect(text) {
    const bytes = await safeStorage.encryptStringAsync(text)
    if (!systemVault.isProtected(bytes)) throw new Error("The keyring can't protect this")
    return bytes
  },
  isProtected: bytes => process.platform !== "linux" || KEYRING_MARKS.includes(Buffer.from(bytes.subarray(0, 3)).toString("latin1")),
  reveal: async bytes => (await safeStorage.decryptStringAsync(Buffer.from(bytes))).result,
}
