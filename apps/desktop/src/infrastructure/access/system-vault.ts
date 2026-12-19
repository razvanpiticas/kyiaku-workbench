import { safeStorage } from "electron"

import type { Vault } from "./grant-store.ts"

/** Linux without a keyring would only disguise a secret with a key that everyone knows. */
const UNPROTECTED = "basic_text"

export const systemVault: Vault = {
  async available() {
    if (!await safeStorage.isAsyncEncryptionAvailable()) return false
    return process.platform !== "linux" || safeStorage.getSelectedStorageBackend() !== UNPROTECTED
  },
  protect: text => safeStorage.encryptStringAsync(text),
  reveal: async bytes => (await safeStorage.decryptStringAsync(Buffer.from(bytes))).result,
}
