import { readFile, rm } from "node:fs/promises"
import { join } from "node:path"

import type { Profile } from "@workbench/contracts"
import { writeWhole } from "@workbench/helper/whole-file"
import { grantSchema, type Grant } from "@workbench/products"

/** The system's own protection for secrets of this member. */
export interface Vault {
  /** False when the system has nothing that could protect a secret. */
  available(): Promise<boolean>
  protect(text: string): Promise<Uint8Array>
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

  available(): Promise<boolean> {
    return this.#vault.available()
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

  async #bytes(file: string): Promise<Uint8Array | undefined> {
    try {
      return await readFile(file)
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined
      throw error
    }
  }
}
