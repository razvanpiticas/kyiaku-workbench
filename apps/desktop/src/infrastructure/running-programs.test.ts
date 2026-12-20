import { spawn } from "node:child_process"
import { once } from "node:events"
import { tmpdir } from "node:os"

import * as agents from "@workbench/agents"
import { afterEach, expect, test, vi } from "vitest"

import { endProgramsIn } from "./running-programs.ts"

vi.mock("@workbench/agents", { spy: true })
afterEach(() => vi.useRealTimers())

// Only Windows needs a command to list its programs. On a busy computer that takes longer than a program may take to end.
test.runIf(process.platform === "win32")("a slow list of programs leaves the time they have to end untouched", async () => {
  vi.useFakeTimers({ toFake: ["Date"] })
  const program = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" })
  await once(program, "spawn")
  const ended = once(program, "exit")
  vi.mocked(agents.powershell).mockImplementation(() => {
    vi.setSystemTime(Date.now() + 14_000)
    const runs = program.exitCode === null && program.signalCode === null
    return Promise.resolve({ code: 0, stdout: runs ? String(program.pid) : "", stderr: "" })
  })
  try {
    await endProgramsIn(tmpdir())
    await ended
    expect(agents.powershell).toHaveBeenCalledTimes(2)
  } finally {
    program.kill("SIGKILL")
  }
})
