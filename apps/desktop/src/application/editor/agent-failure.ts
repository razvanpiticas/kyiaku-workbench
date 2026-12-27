/** Why an agent couldn't go on, in the words that the product keeps. */
export type FailureReason = "Limit" | "SignedOut" | "NoInternet" | "ProviderFailed"

export interface AgentFailure {
  readonly reason: FailureReason
  /** When the agent's plan can be used again. Null when it isn't said, or can't be read. */
  readonly worksAgainAt: Date | null
}

/** Looked at in this order: a message about a lost connection may name anything after it. */
const REASONS: readonly (readonly [FailureReason, RegExp])[] = [
  ["NoInternet", /ENOTFOUND|ECONN|connection refused|can['’]t reach|internet|\bnetwork\b|offline/i],
  ["Limit", /\blimit/i],
  ["SignedOut", /not logged in|\blog ?in\b|\bsign(?:ed)?[ -]in\b|signed out|\b401\b|unauthorized/i],
]
/** "resets 4pm", "resets Mon 12:00am", "resets 10:34am (Europe/Bucharest)", "try again at 10:28 AM", "try again at Jan 3rd, 2027 4:12 PM". */
const AGAIN = /(?:resets|try again at)\s+(?:at\s+)?(?:(?<weekday>sun|mon|tue|wed|thu|fri|sat)[a-z]*,?\s+|(?<month>[a-z]{3})[a-z]*\s+(?<day>\d{1,2})(?:st|nd|rd|th)?,?\s+(?:(?<year>\d{4}),?\s+)?(?:at\s+)?)?(?<hour>\d{1,2})(?::(?<minute>\d{2}))?\s*(?<half>[ap])m(?:\s*\((?<zone>[^)]+)\))?/i
const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"]
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]
const HALF_A_DAY = 12

/** Reads what an agent said about its failure. */
export function failureOf(says: string | null, now: Date): AgentFailure {
  const reason = REASONS.find(([, words]) => words.test(says ?? ""))?.[0] ?? "ProviderFailed"
  return { reason, worksAgainAt: reason === "Limit" ? momentIn(says ?? "", now) : null }
}

/** The next such moment by this computer's clock. */
function momentIn(says: string, now: Date): Date | null {
  const { weekday, month, day, year, hour, minute = "0", half, zone } = AGAIN.exec(says)?.groups ?? {}
  if (hour === undefined || half === undefined) return null
  // An agent names the zone of this computer. In another one the hour would mean another moment.
  if (zone !== undefined && zone !== Intl.DateTimeFormat().resolvedOptions().timeZone) return null
  const hours = Number(hour) % HALF_A_DAY + (half.toLowerCase() === "p" ? HALF_A_DAY : 0)
  const at = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hours, Number(minute))
  if (month !== undefined && day !== undefined) {
    const place = MONTHS.indexOf(month.toLowerCase())
    if (place === -1) return null
    at.setMonth(place, Number(day))
    if (year !== undefined) at.setFullYear(Number(year))
    else if (at <= now) at.setFullYear(at.getFullYear() + 1)
    return at
  }
  if (weekday !== undefined) at.setDate(at.getDate() + (WEEKDAYS.indexOf(weekday.toLowerCase()) - at.getDay() + WEEKDAYS.length) % WEEKDAYS.length)
  if (at <= now) at.setDate(at.getDate() + (weekday === undefined ? 1 : WEEKDAYS.length))
  return at
}
