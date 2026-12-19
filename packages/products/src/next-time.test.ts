import { expect, test } from "vitest"

import { nextTime } from "./next-time.ts"

const next = (schedule: string, zone: string, after: string) => nextTime(schedule, zone, new Date(after))?.toISOString()

test.each([
  // The zone is the routine's: 02:00 in Bucharest is midnight UTC in winter and 23:00 in summer.
  ["0 2 * * *", "Europe/Bucharest", "2026-12-19T10:00:00Z", "2026-12-20T00:00:00.000Z"],
  ["0 2 * * *", "Europe/Bucharest", "2026-07-01T10:00:00Z", "2026-07-01T23:00:00.000Z"],
  ["0 8,16 * * *", "UTC", "2026-12-19T08:00:00Z", "2026-12-19T16:00:00.000Z"],
  ["0 8,16 * * *", "UTC", "2026-12-19T07:59:59Z", "2026-12-19T08:00:00.000Z"],
  ["*/15 * * * *", "UTC", "2026-12-31T23:50:00Z", "2027-01-01T00:00:00.000Z"],
  ["0 9 * * 1-5", "UTC", "2026-12-19T10:00:00Z", "2026-12-21T09:00:00.000Z"],
  ["30 6 1-31/10 * *", "UTC", "2026-12-12T00:00:00Z", "2026-12-21T06:30:00.000Z"],
  // Both day fields written out: the 13th, and every Friday.
  ["0 9 13 * 5", "UTC", "2026-12-12T00:00:00Z", "2026-12-13T09:00:00.000Z"],
  ["0 9 13 * 5", "UTC", "2026-12-14T00:00:00Z", "2026-12-18T09:00:00.000Z"],
  ["0 0 29 2 *", "UTC", "2026-12-19T00:00:00Z", "2028-02-29T00:00:00.000Z"],
  ["0 0 29 2 *", "UTC", "2096-03-01T00:00:00Z", "2104-02-29T00:00:00.000Z"],
  // 03:30 doesn't exist there on 28 March 2027, and comes twice on 31 October 2027.
  ["30 3 * * *", "Europe/Bucharest", "2027-03-27T12:00:00Z", "2027-03-29T00:30:00.000Z"],
  ["30 3 * * *", "Europe/Bucharest", "2027-10-30T12:00:00Z", "2027-10-31T00:30:00.000Z"],
  ["0 0 30 2 *", "UTC", "2026-12-19T00:00:00Z", undefined],
])("%s in %s after %s", (schedule, zone, after, expected) => expect(next(schedule, zone, after)).toBe(expected))

test.each([
  ["* * * *", "UTC"], ["0 2 * * 7", "UTC"], ["0 24 * * *", "UTC"], ["5/15 * * * *", "UTC"], ["*/1 * * * *", "UTC"], ["5-1 * * * *", "UTC"],
  ["@daily", "UTC"], ["0 2 * JAN *", "UTC"], ["0 2,, * * *", "UTC"], ["0 2 * * *", "Mars/Olympus"],
])("%s in %s can't be read", (schedule, zone) => expect(() => next(schedule, zone, "2026-12-19T00:00:00Z")).toThrow())
