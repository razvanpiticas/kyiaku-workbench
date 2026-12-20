import type { SignedIn } from "./product-tools.ts"

/**
 * Tells one session's agent once when the member switched the account of a product. What the agent read before belongs to
 * the account before, and its next call acts as the new one.
 */
export class AccountNews {
  /** The account each product's answers came from last, by the product's name. */
  readonly #heard = new Map<string, SignedIn>()

  /** The agent starts with this account, so there is nothing to tell yet. */
  begin(product: string, account: SignedIn): void {
    if (!this.#heard.has(product)) this.#heard.set(product, account)
  }

  /** Nothing comes back while the account is the one that the agent knows. */
  of(product: string, account: SignedIn): string | undefined {
    const before = this.#heard.get(product)
    this.#heard.set(product, account)
    if (before === undefined || before.id === account.id) return undefined
    return `The member switched the ${product} account in Workbench from ${before.name} to ${account.name}. This answer is from ${account.name}, and so is everything you do there from now on. What you read there before belongs to ${before.name}.`
  }
}
