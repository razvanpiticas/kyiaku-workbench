/** Sunday is 0, as in the schedule. */
const DAYS = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"] as const
const WORKDAYS = "1-5"

/** Only a plain number counts. Everything else a field can hold is said by the line itself. */
const NUMBER = /^\d{1,2}$/

/** Says a schedule the way a person would, in its own time zone. One with no plain words is shown as it is. */
export function scheduleWords(schedule: string, timeZone: string): string {
  const [minute = "", hour = "", day, month, weekday = ""] = schedule.split(" ")
  const said = day === "*" && month === "*" && NUMBER.test(minute) ? regular(minute, hour, weekday) : undefined
  return said === undefined ? `By the schedule ${schedule}, ${timeZone}` : `${said}, ${timeZone}`
}

function regular(minute: string, hour: string, weekday: string): string | undefined {
  if (hour === "*") return weekday === "*" ? `Every hour at :${twoDigits(minute)}` : undefined
  const hours = hour.split(",")
  const days = daysOf(weekday)
  if (days === undefined || !hours.every(part => NUMBER.test(part))) return undefined
  return `${days} at ${listed(hours.map(part => `${twoDigits(part)}:${twoDigits(minute)}`))}`
}

function daysOf(weekday: string): string | undefined {
  if (weekday === "*") return "Every day"
  if (weekday === WORKDAYS) return "Monday to Friday"
  const names = weekday.split(",").map(part => NUMBER.test(part) ? DAYS[Number(part)] : undefined)
  return names.every(name => name !== undefined) ? listed(names) : undefined
}

function listed(parts: readonly string[]): string {
  return parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`
}

function twoDigits(number: string): string {
  return number.padStart(2, "0")
}
