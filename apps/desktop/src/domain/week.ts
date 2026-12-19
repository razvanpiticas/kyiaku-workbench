const DAY_MS = 24 * 60 * 60 * 1000
const DAYS = 7
/** Sunday is day 0, and weeks start on Monday. */
const FROM_MONDAY = 6

/** The Monday of the UTC week a moment falls in, such as 2026-12-14. */
export function weekOf(moment: Date): string {
  const monday = moment.getTime() - (moment.getUTCDay() + FROM_MONDAY) % DAYS * DAY_MS
  return new Date(monday).toISOString().slice(0, "2026-12-14".length)
}
