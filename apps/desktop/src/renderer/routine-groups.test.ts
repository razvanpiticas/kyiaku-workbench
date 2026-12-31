import type { RoutineRow, RoutinesEvent, RoutineSource } from "@workbench/contracts"
import { expect, test } from "vitest"

import { needsPerson, productsOf, projectsOf, tabWords } from "./routine-groups.ts"

const ROW: RoutineRow = {
  id: "mentat/1", source: "mentat", label: "Mentat · Shop · Nightly linker", name: "Nightly linker", project: { id: "shop", name: "Shop" }, adminOnly: false,
  schedule: "0 1 * * *", timeZone: "UTC", isOn: true, isTicked: true, canManage: true, state: { kind: "on" },
}
const OFF: RoutineRow = { ...ROW, isOn: false, isTicked: false, state: { kind: "off" } }
const AT = "2026-12-22T23:04:00.000Z"
const RUNNING: RoutineRow = { ...ROW, state: { kind: "running", sinceUtc: AT } }
const FAILED: RoutineRow = { ...ROW, last: { outcome: "Failed", atUtc: AT, hasReport: false } }
const MENTAT: RoutineSource = { id: "mentat", product: "mentat", label: "Mentat", routinesPer: "project", reading: false }
const SIGNED_OUT = { code: "denied", reason: "Sign in to Mentat to see its routines.", recovery: "signIn" } as const

test("each product has one tab in the named order, a new one comes last, and the service with a problem speaks for its product", () => {
  const sources = [
    { ...MENTAT, id: "new", product: "new", label: "New" }, { ...MENTAT, id: "fuseki", product: "fuseki", label: "Fuseki" }, { ...MENTAT, id: "benevox", product: "benevox", label: "Benevox" },
    MENTAT, { ...MENTAT, id: "platform", problem: SIGNED_OUT },
  ]
  const event: RoutinesEvent = { type: "routines", sources, rows: [ROW, { ...ROW, id: "platform/1", source: "platform" }], unsaved: false }
  expect(productsOf(event).map(({ source, rows }) => [source.id, rows.map(({ id }) => id)])).toEqual([["platform", ["mentat/1", "platform/1"]], ["benevox", []], ["fuseki", []], ["new", []]])
})

test("two projects of the same name stay apart, and what belongs to no project comes last", () => {
  const { project: _, ...free } = ROW
  const other = { ...ROW, project: { id: "shop-2", name: "Shop" } }
  expect(projectsOf([free, ROW, other, OFF]).map(({ project, rows }) => [project?.id, rows.length])).toEqual([["shop", 2], ["shop-2", 1], [undefined, 1]])
})

test.each<[string, RoutineRow, boolean]>([
  ["its agent asked something", { ...OFF, state: { kind: "question" } }, true],
  ["it was missed for want of a sign-in", { ...ROW, state: { kind: "signedOut", product: "Mentat", account: "member@example.test" } }, true],
  ["it failed and is on here", FAILED, true],
  ["it failed and runs again", { ...FAILED, state: RUNNING.state }, false],
  ["it failed once and is off", { ...OFF, last: { outcome: "Failed", atUtc: AT, hasReport: false } }, false],
  ["it is on", ROW, false],
])("a person is needed or not when %s", (_, row, isNeeded) => {
  expect(needsPerson(row)).toBe(isNeeded)
})

test.each<[string, Partial<RoutineSource>, readonly RoutineRow[], ReturnType<typeof tabWords>]>([
  ["what needs the member first, and what runs", {}, [ROW, FAILED, RUNNING], { mark: "you", words: ["1 needs you", "1 running"] }],
  ["how many are on here", {}, [ROW, ROW, OFF], { mark: "on", words: ["2 on here"] }],
  ["that none is on here", {}, [OFF], { mark: undefined, words: ["None on here"] }],
  ["how many wait until background routines are on again", {}, [{ ...ROW, state: { kind: "paused", computer: "DESKTOP-1" } }, OFF], { mark: undefined, words: ["1 paused"] }],
  ["that nobody is signed in, which holds up what is on here", { problem: SIGNED_OUT }, [ROW], { mark: "you", words: ["Signed out"] }],
  ["that nobody is signed in, which holds nothing up", { problem: SIGNED_OUT }, [], { mark: undefined, words: ["Signed out"] }],
  ["that the product couldn't be read", { problem: { code: "timeout", reason: "Mentat didn't answer in time.", recovery: "retry" } }, [OFF], { mark: undefined, words: ["Couldn’t load"] }],
  ["that it is being read", { reading: true }, [], { mark: undefined, words: ["Checking…"] }],
  ["that there is none", {}, [], { mark: undefined, words: ["None yet"] }],
])("a tab says %s", (_, source, rows, said) => {
  expect(tabWords({ source: { ...MENTAT, ...source }, rows })).toEqual(said)
})
