import { expect, test } from "vitest"

import { failureOf } from "./agent-failure.ts"

const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone
/** A Sunday. */
const NOW = new Date(2026, 11, 27, 13, 30)

/** What the installed versions of both agents said, see "Tried with both agents" in the architecture. */
test.each([
  ["You've hit your 5-hour limit · resets 4pm", "Limit", new Date(2026, 11, 27, 16)],
  [`You've hit your 5-hour limit · resets 10:34am (${ZONE})`, "Limit", new Date(2026, 11, 28, 10, 34)],
  ["You've hit your 5-hour limit · resets 10:34am (Pacific/Kiritimati)", "Limit", null],
  ["You've hit your weekly limit · resets Mon 12:00am", "Limit", new Date(2026, 11, 28)],
  ["You've hit your weekly limit · resets Sun 1pm", "Limit", new Date(2027, 0, 3, 13)],
  ["You’ve hit your usage limit. Upgrade to Pro (https://example.test) or try again at 10:28 AM.", "Limit", new Date(2026, 11, 28, 10, 28)],
  ["You’ve hit your usage limit. Try again at Jan 3rd, 2027 4:12 PM.", "Limit", new Date(2027, 0, 3, 16, 12)],
  ["API Error: Request rejected (429) · This request would exceed your account's rate limit.", "Limit", null],
  ["Not logged in · Please run /login", "SignedOut", null],
  ["unexpected status 401 Unauthorized: invalid x-api-key", "SignedOut", null],
  ["API Error: Connection refused (ECONNREFUSED)", "NoInternet", null],
  ["API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)", "NoInternet", null],
  ["Credit balance is too low", "ProviderFailed", null],
  ["API Error: 500 Internal server error.", "ProviderFailed", null],
  [null, "ProviderFailed", null],
] as const)("%s", (says, reason, worksAgainAt) => {
  expect(failureOf(says, NOW)).toEqual({ reason, worksAgainAt })
})
