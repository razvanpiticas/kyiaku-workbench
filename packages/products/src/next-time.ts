/** Minute, hour, day of the month, month and day of the week, where Sunday is 0. The products store nothing wider. */
const FIELDS = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 6]] as const

/** A star, a number or a range, the last two only with a step of at least 2. */
const TERM = /^(?:(\*)|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/

/** Long enough for the 29th of February, also around a century without one. */
const SEARCH_DAYS = 8 * 366 + 1
const MINUTE_MS = 60_000
const DAY_MS = 24 * 60 * MINUTE_MS

/** When a routine is due next after this moment, or nothing when its days never come. Throws when the schedule or zone can't be read. */
export function nextTime(schedule: string, timeZone: string, after: Date): Date | undefined {
  const fields = schedule.trim().split(/\s+/)
  if (fields.length !== FIELDS.length) throw new Error("A schedule has five fields")
  const [minutes, hours, days, months, weekdays] = FIELDS.map(([min, max], index) => valuesOf(fields[index] ?? "", min, max))
  if (!minutes || !hours || !days || !months || !weekdays) throw new Error("A schedule has five fields")
  // Cron's own rule: with both day fields written out, either one is enough.
  const eitherDay = fields[2] !== "*" && fields[4] !== "*"
  const wall = wallClock(timeZone)

  const today = new Date(wall(after.getTime()))
  for (let offset = 0; offset <= SEARCH_DAYS; offset += 1) {
    const day = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + offset))
    const [inMonth, inWeek] = [days.has(day.getUTCDate()), weekdays.has(day.getUTCDay())]
    if (!months.has(day.getUTCMonth() + 1) || !(eitherDay ? inMonth || inWeek : inMonth && inWeek)) continue
    for (const hour of hours) {
      for (const minute of minutes) {
        const time = momentOf(day.getTime() + (hour * 60 + minute) * MINUTE_MS, wall)
        if (time !== undefined && time > after.getTime()) return new Date(time)
      }
    }
  }
  return undefined
}

/** The numbers one field allows, in rising order. */
function valuesOf(field: string, min: number, max: number): Set<number> {
  const values = new Set<number>()
  for (const term of field.split(",")) {
    const [, star, from, to, every] = TERM.exec(term) ?? []
    const first = star ? min : Number(from)
    const last = star ? max : Number(to ?? from)
    const step = every === undefined ? 1 : Number(every)
    const stepped = every === undefined || ((star ?? to) !== undefined && step >= 2 && step <= max)
    if (!(first >= min && first <= last && last <= max && stepped)) throw new Error("A field of the schedule can't be read")
    for (let value = first; value <= last; value += step) values.add(value)
  }
  return new Set([...values].sort((a, b) => a - b))
}

/** Reads what a clock in this zone shows at a moment. The answer is that date and time as if it were UTC. */
function wallClock(timeZone: string): (time: number) => number {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric",
  })
  return time => {
    const parts = Object.fromEntries(format.formatToParts(time).map(({ type, value }) => [type, Number(value)]))
    const { year = NaN, month = NaN, day = NaN, hour = NaN, minute = NaN } = parts
    return Date.UTC(year, month - 1, day, hour, minute)
  }
}

/** The moment a clock in the zone shows this time, the first one if it does so twice. A time that summer time skips has none. */
function momentOf(shown: number, wall: (time: number) => number): number | undefined {
  const offsets = [shown - DAY_MS, shown + DAY_MS].map(time => wall(time) - time)
  return offsets.map(offset => shown - offset).sort((a, b) => a - b).find(time => wall(time) === shown)
}
