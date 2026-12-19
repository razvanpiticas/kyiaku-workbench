import { expect, test } from "vitest"

import { weekOf } from "./week.ts"

test.each([
  ["2026-12-14T00:00:00.000Z", "2026-12-14"],
  ["2026-12-20T23:59:59.999Z", "2026-12-14"],
  ["2026-12-21T00:00:00.000Z", "2026-12-21"],
  ["2027-01-03T12:00:00.000Z", "2026-12-28"],
  // Already Monday in Bucharest, still Sunday in UTC.
  ["2026-12-21T01:30:00.000+02:00", "2026-12-14"],
])("%s belongs to the week of %s", (moment, week) => {
  expect(weekOf(new Date(moment))).toBe(week)
})
