import { spawn } from "node:child_process"

import type { Program } from "../application/wake.ts"

export interface ProgramStart {
  readonly file: string
  readonly args: readonly string[]
}

/** Workbench in a process of its own. It goes on when the helper ends, and gets the variables of the member's desktop from it. */
export class InstalledProgram implements Program {
  readonly #start: ProgramStart

  constructor(start: ProgramStart) {
    this.#start = start
  }

  async run(): Promise<void> {
    const child = spawn(this.#start.file, [...this.#start.args], { detached: true, stdio: "ignore" })
    child.unref()
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once("error", reject)
      child.once("exit", resolve)
    })
    if (code !== 0) throw new Error(`Workbench ended with ${code ?? "a signal"}`)
  }
}
