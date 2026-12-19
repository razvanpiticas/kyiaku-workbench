import { METRIC_KIND, metricSchema } from "@workbench/contracts"
import { expect, test } from "vitest"

import { aggregate, percentOf } from "../../apps/desktop/src/application/measures.ts"
import { COHORT, REPEATED, WEEK } from "../fixtures/cohort.ts"

const MEASURED = {
  weeklyUse: { count: 2, of: 3 },
  firstSession: { count: 2, of: 4 },
  lastStep: { agentInstalled: 1, opened: 1 },
  shownInPlace: { count: 2, of: 3 },
}

test("the cohort holds only events that Workbench may send", () => {
  for (const event of COHORT.events) expect(metricSchema.parse(event)).toEqual(event)
})

test("a week gives its four measures, and repeated events change nothing", () => {
  expect(aggregate(COHORT)).toEqual(MEASURED)
  expect(aggregate(REPEATED)).toEqual(MEASURED)
})

test("two shown runs of three writing runs are 66.7 percent", () => {
  expect(percentOf({ count: 2, of: 3 })).toBe(66.7)
  expect(percentOf({ count: 0, of: 3 })).toBe(0)
})

test("without anybody to measure there is no data, and without a session there is a real zero", () => {
  expect(aggregate({ week: WEEK, events: [], agentUses: [] })).toEqual({
    weeklyUse: undefined, firstSession: undefined, lastStep: undefined, shownInPlace: undefined,
  })
  const unfinished = COHORT.events.filter(({ kind }) => kind === METRIC_KIND.installed || kind === METRIC_KIND.step)
  expect(aggregate({ ...COHORT, events: unfinished })).toEqual({
    weeklyUse: { count: 0, of: 3 },
    firstSession: { count: 0, of: 4 },
    // Nothing is known about Dan's setup.
    lastStep: { agentReady: 1, agentInstalled: 1, opened: 1, unknown: 1 },
    shownInPlace: undefined,
  })
})

test("another week measures its own installations, members and runs", () => {
  expect(aggregate({ ...COHORT, week: "2026-12-07" })).toEqual({
    weeklyUse: { count: 0, of: 1 },
    firstSession: { count: 1, of: 1 },
    lastStep: undefined,
    shownInPlace: undefined,
  })
})
