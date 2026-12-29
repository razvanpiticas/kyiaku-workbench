/** What an entry of `map.ts` says. */

export type Project = "e2e" | "native" | "live" | "video"

export interface Entry {
  /** What the files do, which says why these specs cover them. */
  readonly why: string
  /** Globs from the root of the checkout, with forward slashes. */
  readonly sources: readonly string[]
  readonly e2e?: Specs
  readonly native?: Specs
  readonly live?: Specs
  readonly video?: Specs
  /** Vitest files that read the sources without importing them. */
  readonly unit?: readonly string[]
  /** A file of the tests that uses the sources by a name it puts together: what uses it is selected too. */
  readonly usedLike?: string
  /** Checks of the whole checkout that a change here needs: ESLint on every file, every unit test, or Playwright listing every spec of every project. */
  readonly whole?: readonly Whole[]
  /** Sources that are lists whose rows don't know each other. */
  readonly rows?: Rows
}

/** A change that only adds rows to these lists leaves all others as they were, so it selects other specs than its entry. */
export interface Rows {
  /** The form of a row in each list. An import on a line of its own counts too: one that doesn't load fails the type check. */
  readonly of: Readonly<Record<string, RegExp>>
  /** One row in another's place counts too. Left out where a row that goes takes something away from everybody. */
  readonly mayChange?: true
  /** What a row can break, besides what its feature's own files select. Left out for one that breaks nothing there. */
  readonly e2e?: Specs
  readonly native?: Specs
}

export type Whole = "lint" | "units" | "list"

/** Spec names without folder and ending, or every spec of the project. */
export type Specs = readonly string[] | "all"
