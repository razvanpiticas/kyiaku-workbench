import { expect, test } from "vitest"

import { scheduleWords } from "./schedule-words.ts"

test.each([
  ["0 1 * * *", "Europe/Bucharest", "Every day at 01:00, Europe/Bucharest"],
  ["0 9 * * 1", "UTC", "Mondays at 09:00, UTC"],
  ["0 9 * * 1,4", "UTC", "Mondays and Thursdays at 09:00, UTC"],
  ["0 7 * * 1-5", "Europe/Bucharest", "Monday to Friday at 07:00, Europe/Bucharest"],
  ["0 8,16 * * *", "Europe/Bucharest", "Every day at 08:00 and 16:00, Europe/Bucharest"],
  ["5 6,12,18 * * 0", "UTC", "Sundays at 06:05, 12:05 and 18:05, UTC"],
  ["15 * * * *", "UTC", "Every hour at :15, UTC"],
  // What has no short words is shown as the product keeps it.
  ["*/15 * * * *", "UTC", "By the schedule */15 * * * *, UTC"],
  ["0 */3 * * *", "UTC", "By the schedule 0 */3 * * *, UTC"],
  ["15 * * * 1", "UTC", "By the schedule 15 * * * 1, UTC"],
  ["0 0 13 * 5", "UTC", "By the schedule 0 0 13 * 5, UTC"],
  ["0 9 1 1 *", "UTC", "By the schedule 0 9 1 1 *, UTC"],
  ["0 9 * * 1-3", "UTC", "By the schedule 0 9 * * 1-3, UTC"],
])("%s in %s reads: %s", (schedule, timeZone, words) => {
  expect(scheduleWords(schedule, timeZone)).toBe(words)
})
