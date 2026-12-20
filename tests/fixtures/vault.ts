import type { Vault } from "../../apps/desktop/src/infrastructure/access/grant-store.ts"

/** Protected storage that keeps everything readable, for tests about something else. */
export const openVault: Vault = {
  state: () => Promise.resolve("ready"),
  protect: text => Promise.resolve(Buffer.from(text)),
  isProtected: () => true,
  reveal: bytes => Promise.resolve(Buffer.from(bytes).toString()),
}

/** The same storage on a computer whose keyring nobody unlocked. What was kept before is still there. */
export const lockedVault: Vault = {
  ...openVault,
  state: () => Promise.resolve("locked"),
  protect: () => Promise.reject(new Error("locked")),
  reveal: () => Promise.reject(new Error("locked")),
}
