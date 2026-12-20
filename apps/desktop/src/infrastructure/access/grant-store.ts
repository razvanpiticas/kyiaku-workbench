import { readdir, readFile, rm } from "node:fs/promises"
import { join } from "node:path"

import type { Profile } from "@workbench/contracts"
import { writeWhole } from "@workbench/helper/whole-file"
import { grantSchema, type Grant } from "@workbench/products"

/** Nothing could protect a secret while the keyring is missing or locked. One that doesn't answer counts as locked. */
export type VaultState = "ready" | "missing" | "locked"

/** The system's own protection for secrets of this member. */
export interface Vault {
  state(): Promise<VaultState>
  /** Rejects when the result would be readable without the member's own system account. */
  protect(text: string): Promise<Uint8Array>
  /** False for bytes that anyone with the file could read. */
  isProtected(bytes: Uint8Array): boolean
  reveal(bytes: Uint8Array): Promise<string>
}

/** Keeps each agent's access to a product apart, unreadable without the member's own system account. */
export class GrantStore {
  readonly #folder: string
  readonly #vault: Vault
  readonly #unreadable: (error: unknown) => void

  constructor(folder: string, vault: Vault, unreadable: (error: unknown) => void) {
    this.#folder = folder
    this.#vault = vault
    this.#unreadable = unreadable
  }

  vaultState(): Promise<VaultState> {
    return this.#vault.state()
  }

  /** Deletes what lies here without protection. An earlier version could leave it while the keyring was locked. */
  async removeUnprotected(): Promise<void> {
    try {
      for (const name of await this.#names()) {
        await this.#bytes(join(this.#folder, name)).catch(this.#unreadable)
      }
    } catch (error) {
      // Nothing can be read from such a folder either, so Workbench still starts.
      this.#unreadable(error)
    }
  }

  /** A grant that can't be read, such as one from another computer, counts as none. Connecting replaces it. */
  async read(profile: Profile, product: string): Promise<Grant | undefined> {
    const bytes = await this.#bytes(this.#file(profile, product))
    if (bytes === undefined) return undefined
    try {
      return grantSchema.parse(JSON.parse(await this.#vault.reveal(bytes)))
    } catch (error) {
      this.#unreadable(error)
      return undefined
    }
  }

  async write(profile: Profile, product: string, grant: Grant): Promise<void> {
    await writeWhole(this.#file(profile, product), await this.#vault.protect(JSON.stringify(grant)))
  }

  async remove(profile: Profile, product: string): Promise<void> {
    await rm(this.#file(profile, product), { force: true })
  }

  #file({ agent, profileId }: Profile, product: string): string {
    return join(this.#folder, `${agent}.${profileId}.${product}`)
  }

  /** Whatever anyone could read is no secret any more. It is deleted and never used. */
  async #bytes(file: string): Promise<Uint8Array | undefined> {
    const bytes = await unlessAbsent(readFile(file))
    if (bytes === undefined || this.#vault.isProtected(bytes)) return bytes
    this.#unreadable(new Error("An agent's access had no protection"))
    await rm(file, { force: true })
    return undefined
  }

  async #names(): Promise<readonly string[]> {
    const entries = await unlessAbsent(readdir(this.#folder, { withFileTypes: true })) ?? []
    return entries.filter(entry => entry.isFile()).map(({ name }) => name)
  }
}

async function unlessAbsent<T>(reading: Promise<T>): Promise<T | undefined> {
  try {
    return await reading
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined
    throw error
  }
}
