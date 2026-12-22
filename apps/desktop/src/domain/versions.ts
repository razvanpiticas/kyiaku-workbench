/**
 * The versions beside the installed one. A new version becomes `active` only after it proved that it starts, so
 * losing power at any moment leaves the last working version in place.
 */
export interface Versions<Problem extends string> {
  /** Runs instead of the installed version. */
  readonly active?: string | undefined
  /** Verified and waiting for a restart. */
  readonly next?: string | undefined
  /** Started for the first time and not proven yet. */
  readonly trial?: string | undefined
  readonly failed?: { readonly version: string, readonly problem: Problem } | undefined
}

const VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-dev\.(\d+))?$/

/** A version without "-dev" is newer than every dev of the same number. Between two devs the higher run is newer. */
export function isNewer(version: string, than: string): boolean {
  const [left, right] = [parts(version), parts(than)]
  if (!left || !right) return false
  const different = left.findIndex((part, index) => part !== right[index])
  return different !== -1 && (left[different] ?? 0) > (right[different] ?? 0)
}

/** Major, minor, patch and the dev run, where a version without a run counts as above every run. */
function parts(version: string): readonly number[] | undefined {
  const match = VERSION.exec(version)
  if (!match) return undefined
  const [, major, minor, patch, run] = match
  return [Number(major), Number(minor), Number(patch), run === undefined ? Infinity : Number(run)]
}

/** The version that runs in place of the installed one. An installation by hand may have overtaken it. */
export function replacement({ active }: Versions<string>, installed: string): string | undefined {
  return active !== undefined && isNewer(active, installed) ? active : undefined
}

/** The version to try at this start. An installation by hand may have overtaken this one too. */
export function candidate({ next }: Versions<string>, installed: string): string | undefined {
  return next !== undefined && isNewer(next, installed) ? next : undefined
}

/**
 * Forgets what an older or equal version can't offer the running one, which has proven itself by asking. A newer
 * `active` stays: when the installed version runs in spite of it, something stopped that one start only.
 */
export function relevant<P extends string>({ active, next, trial, failed }: Versions<P>, running: string): Versions<P> {
  const working = trial === running ? trial : active
  return {
    ...(working !== undefined && !isNewer(running, working) && { active: working }),
    ...(next !== undefined && isNewer(next, running) && { next }),
    ...(failed && isNewer(failed.version, running) && { failed }),
  }
}

/** Records the failure before it can happen, so a download that just stops is still known. */
export function failing<P extends string>(versions: Versions<P>, version: string, problem: P): Versions<P> {
  return { ...versions, failed: { version, problem } }
}

export function prepared<P extends string>({ active }: Versions<P>, version: string): Versions<P> {
  return { active, next: version }
}

export function trying<P extends string>({ active, next }: Versions<P>): Versions<P> {
  return { active, trial: next }
}

export function proven<P extends string>({ trial }: Versions<P>): Versions<P> {
  return { active: trial }
}

/** For a proven version the system can't start any more, so that it is downloaded again. */
export function withoutActive<P extends string>(versions: Versions<P>): Versions<P> {
  return { ...versions, active: undefined }
}

/** Returns to the version before the trial. */
export function rejected<P extends string>({ active, trial }: Versions<P>, problem: P): Versions<P> {
  return { active, ...(trial !== undefined && { failed: { version: trial, problem } }) }
}
