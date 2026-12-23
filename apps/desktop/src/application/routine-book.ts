import { runsHere, type ProductRoutine, type ThisComputer } from "./routine-rows.ts"

export interface Account {
  readonly id: string
  readonly name: string
}

/** What a product listed, and to whom. */
export interface RoutineReading {
  readonly account: Account
  readonly routines: readonly ProductRoutine[]
}

/**
 * The first scheduled time that this computer couldn't even ask for, because the routine's account wasn't signed in. When
 * the next ones came only the product knows, which tells them the same reason.
 */
export interface NotStarted {
  readonly routineId: string
  readonly projectId: string | null
  readonly scheduledForUtc: string
  readonly reason: "SignedOut"
}

/** What this computer knows of the routines of one source. */
export interface BookedRoutines extends RoutineReading {
  /** Its product hears of them once the account is signed in again. */
  readonly notStarted: readonly NotStarted[]
}

/** Keeps what the products said last, so that the page has its rows while nobody is signed in, and a start without a window knows whom to ask. */
export interface RoutineBook {
  read(): ReadonlyMap<string, BookedRoutines>
  /** What was written counts from now on, also when the disk refuses it, which rejects. */
  write(source: string, kept: BookedRoutines): Promise<void>
}

/**
 * The book after a product listed its routines again. One that runs here as another account stays, although this account
 * may not see it: its times go on, and only a sign-in as that account can say more.
 */
export function relisted(before: BookedRoutines | undefined, list: RoutineReading, computer: ThisComputer): BookedRoutines {
  const others = before?.routines.filter(routine =>
    isDutyOf(routine, computer) && routine.runner?.account.id !== list.account.id && !list.routines.some(({ id }) => id === routine.id)) ?? []
  const routines = [...list.routines, ...others]
  return {
    account: list.account, routines,
    notStarted: before?.notStarted.filter(({ routineId }) => routines.some(routine => routine.id === routineId && isDutyOf(routine, computer))) ?? [],
  }
}

/** True when this computer has to start the routine at its times. */
export function isDutyOf(routine: ProductRoutine, computer: ThisComputer): boolean {
  return routine.isOn && runsHere(routine, computer)
}
