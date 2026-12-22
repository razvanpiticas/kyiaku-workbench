import type { RoutineState } from "@workbench/contracts"
import { expect, test } from "vitest"

import { lastWords, moment, stateWords } from "./routine-words.ts"

const AT = "2026-12-22T23:04:00.000Z"
const CLOCK = new Date(AT).toLocaleTimeString(undefined, { timeStyle: "short" })

test.each<[RoutineState, string]>([
  [{ kind: "off" }, "Off"],
  [{ kind: "on" }, "On"],
  [{ kind: "elsewhere", computer: "DESKTOP-2", plugin: false }, "Off here · runs on DESKTOP-2"],
  [{ kind: "elsewhere", computer: "DESKTOP-2", plugin: true }, "Off here · runs on DESKTOP-2 · plugin"],
  [{ kind: "noComputer" }, "No computer runs this yet"],
  [{ kind: "noProjects" }, "No projects to scan"],
  [{ kind: "running", sinceUtc: AT }, `Running since ${CLOCK}`],
  [{ kind: "runningElsewhere", computer: "DESKTOP-2", sinceUtc: AT }, `Running on DESKTOP-2 since ${CLOCK}`],
  [{ kind: "inSession", member: "Mara" }, "Running in a session of Mara"],
  [{ kind: "queued", routine: "Nightly linker" }, "Waiting for Nightly linker"],
  [{ kind: "agentBusy", agent: "Producer" }, "Waiting: Producer is working on another run"],
  [{ kind: "stillRunning" }, "Waiting: the run before it is still going"],
  [{ kind: "question" }, "Waiting for you"],
  [{ kind: "paused", computer: "DESKTOP-1" }, "Paused: background routines are off on DESKTOP-1"],
  [{ kind: "signedOut", product: "Mentat", account: "member@example.test" }, "Missed: sign in to Mentat as member@example.test"],
])("%o reads: %s", (state, words) => {
  expect(stateWords(state)).toBe(words)
})

test("the last line says how it ended, when and why", () => {
  expect(lastWords({ outcome: "Completed", atUtc: AT, hasReport: true })).toBe(`Completed ${moment(AT)}`)
  expect(lastWords({ outcome: "Failed", atUtc: AT, reason: "Claude Code is signed out.", hasReport: true })).toBe(`Failed ${moment(AT)}: Claude Code is signed out.`)
  expect(lastWords({ outcome: "Stopped", atUtc: AT, endedBy: "Mara", hasReport: true })).toBe(`Stopped by Mara ${moment(AT)}`)
  expect(lastWords({ outcome: "Missed", atUtc: AT, reason: "Computer was not available", hasReport: false })).toBe(`Missed ${moment(AT)}: Computer was not available`)
})
