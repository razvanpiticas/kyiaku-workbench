const MINUTE_MS = 60_000

/** How long this computer goes without contact to the products. Whatever asks for the shortest time decides. */
export const CONTACT_MS = {
  /** A routine is on here. The helper looks every 30 seconds, so 4.5 minutes pass at most. */
  on: 4 * MINUTE_MS,
  /** A routine runs here. The contact also tells its product that this computer is still at it. */
  running: 2 * MINUTE_MS,
  /** A routine waits here for its turn or for its agent. */
  waiting: MINUTE_MS,
} as const

export interface Duties {
  readonly on: boolean
  readonly running: boolean
  readonly waiting: boolean
  /** The next times of the routines here, by this computer's clock. */
  readonly due: readonly Date[]
}

/** A time of a product by this computer's clock, which may be wrong. `theirNow` is the product's clock at its answer. */
export function onThisClock(at: Date, theirNow: Date, now: Date): Date {
  return new Date(now.getTime() + at.getTime() - theirNow.getTime())
}

/** When the products have to hear from this computer again. Nothing comes back when it has no duty. */
export function nextContact({ on, running, waiting, due }: Duties, now: Date): Date | undefined {
  const limits = [...on ? [CONTACT_MS.on] : [], ...running ? [CONTACT_MS.running] : [], ...waiting ? [CONTACT_MS.waiting] : []]
  if (limits.length === 0) return undefined
  const next = Math.min(now.getTime() + Math.min(...limits), ...due.map(time => time.getTime()))
  return new Date(Math.max(next, now.getTime()))
}
