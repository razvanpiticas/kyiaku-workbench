import { MOST_SAID } from "@workbench/contracts"
import { Terminal } from "@xterm/xterm"
import { expect, test } from "vitest"

import { asksOnScreen, isOfflineOnScreen, shortened } from "./failure-words.ts"
import { ProgramStatus, type Said } from "./program-status.ts"

function terminal() {
  const said: (Said | undefined)[] = []
  const status = new ProgramStatus(now => said.push(now))
  return { status, said }
}

test("a program hears that its terminal listens, and the answer itself is no question", () => {
  const { status, said } = terminal()
  expect(status.speaks).toBe(false)
  expect(status.hear("?:states=idle,working:kinds=permission")).toBe(false)
  expect(status.speaks).toBe(false)
  expect(status.hear("?")).toBe(true)
  expect(status.speaks).toBe(true)
  expect(said).toEqual([])
})

test("what both agents say becomes work, a question, rest or a failure", () => {
  const { status, said } = terminal()
  for (const words of ["state=working:app=claude-code", "state=blocked:app=codex:kind=permission:msg=YQ==", "state=done:app=codex", "state=idle", "state=error"]) status.hear(words)
  expect(said.map(now => now?.activity)).toEqual(["working", "waiting", "resting", "resting", "failed"])
  for (const words of ["state=dancing", "", "app=codex", "state=constructor"]) expect(status.hear(words)).toBe(false)
  expect(said).toHaveLength(5)
})

test("a failure comes with the agent's own words, and an agent without a sign-in has failed too", () => {
  const { status, said } = terminal()
  const sent = (words: string) => btoa(String.fromCharCode(...new TextEncoder().encode(words)))
  status.hear(`state=error:app=claude-code:msg=${sent("You've hit your 5-hour limit · resets 4pm")}`)
  status.hear(`state=blocked:kind=auth:msg=${sent("Not logged in · Please run /login")}`)
  status.hear("state=error:app=codex")
  status.hear("state=error:msg=%")
  expect(said).toEqual([
    { activity: "failed", message: "You've hit your 5-hour limit · resets 4pm" }, { activity: "failed", message: "Not logged in · Please run /login" }, { activity: "failed" }, { activity: "failed" },
  ])
})

test("a long failure is cut to what the product keeps, which counts an emoji as two, and never in the middle of one", () => {
  expect(shortened("Too many requests")).toBe("Too many requests")
  expect(shortened(`⏳${"a".repeat(300)}`)).toHaveLength(MOST_SAID)
  expect(shortened(`🚫${"a".repeat(300)}`)).toHaveLength(MOST_SAID)
  expect(shortened(`${"a".repeat(MOST_SAID - 1)}🚫`)).toBe("a".repeat(MOST_SAID - 1))
})

test("Codex without a connection is known by its status row, and not by what an agent writes about one", async () => {
  // The first is drawn by Codex 0.180.0.
  for (const [row, isOffline] of [["• Reconnecting... waiting for network (3m 19s • esc to interrupt)", true], ["• Working (3m 19s • esc to interrupt)", false], ["• Reconnecting... is what Codex says without a network.", false]] as const) {
    const screen = new Terminal({ cols: 100, rows: 34, allowProposedApi: true })
    await new Promise<void>(resolve => screen.write(`• I read the words.\r\n\r\n${row}\r\n  └ Connection failed: error sending request\r\n\r\n› Ask Codex to do anything`, resolve))
    expect(isOfflineOnScreen(screen.buffer.active)).toBe(isOffline)
    screen.dispose()
  }
})

test("a question of Codex that it doesn't stop for is known by its two rows, and not by what an agent writes about one", async () => {
  // The first is drawn by Codex 0.180.0.
  for (const [rows, asks] of [["• Queued follow-up inputs\r\n  ? 1 question\r\n    shift+← to answer", true], ["• I have\r\n  ? 1 question\r\n  and go on.", false]] as const) {
    const screen = new Terminal({ cols: 100, rows: 34, allowProposedApi: true })
    await new Promise<void>(resolve => screen.write(`• Working (3m 04s • esc to interrupt)\r\n\r\n${rows}\r\n\r\n› Ask Codex to do anything`, resolve))
    expect(asksOnScreen(screen.buffer.active)).toBe(asks)
    screen.dispose()
  }
})

test("several programs in one terminal count together, and a question comes first", () => {
  const { status, said } = terminal()
  const last = () => said.at(-1)?.activity
  status.hear("state=working:id=one")
  status.hear("state=blocked:id=two")
  status.hear("state=idle:id=one")
  expect(last()).toBe("waiting")
  status.hear("state=clear:id=two")
  expect(last()).toBe("resting")
  status.hear("state=clear")
  expect(said.at(-1)).toBeUndefined()
  status.hear("state=working")
  status.forget()
  expect(said.at(-1)).toBeUndefined()
  expect(status.speaks).toBe(false)
})
