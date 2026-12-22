import type { Failure } from "@workbench/contracts"

import type { Account } from "./routine-book.ts"

interface Unanswered {
  readonly ok: false
  readonly error: Failure
  /** The product's own rule that said no. The sentence stands in the error. */
  readonly refusal?: string
  /** The account that the product doesn't let in. */
  readonly denied?: Account
}

export type ProductAnswer<T> = { readonly ok: true, readonly value: T } | Unanswered

/** Nobody is signed in to the product, or another account than the one that was asked for. Nothing was sent. */
export function needsSignIn(answer: ProductAnswer<unknown>): boolean {
  return !answer.ok && answer.error.recovery === "signIn"
}

/** The product may have done what it was asked for, and its answer never came. */
export function isLost(answer: ProductAnswer<unknown>): boolean {
  return !answer.ok && ["timeout", "offline", "uncertain"].includes(answer.error.code)
}
