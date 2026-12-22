/** What the program does for the member's routines, with or without a window. */
export interface RoutineWork {
  /** Asks what is due on this computer and starts it. One that is asked for while another goes on makes that one look once more. */
  check(): Promise<void>
  /** Resolves once no check goes on, no routine runs and none waits, so that the program may end. */
  idle(): Promise<void>
  /** Ends the routines that run. */
  dispose(): Promise<void>
}

/** When the helper starts Workbench without its window. */
export interface WakePlan {
  /** Without a time nothing wakes this computer. */
  set(at: Date | undefined): Promise<void>
}
