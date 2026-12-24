import type { ExportOrder } from "@workbench/contracts"

type Lines = ExportOrder["lines"]

const MS_PER_SECOND = 1000
const MS_PER_MINUTE = 60 * MS_PER_SECOND
const MS_PER_HOUR = 60 * MS_PER_MINUTE

/** Subtitles for YouTube and most players. */
export function srtOf(lines: Lines): string {
  return lines.map(({ startMs, endMs, text }, index) => `${index + 1}\n${timeOf(startMs, ",")} --> ${timeOf(endMs, ",")}\n${oneParagraph(text)}\n`).join("\n")
}

/** The same for a web page. */
export function vttOf(lines: Lines): string {
  return `WEBVTT\n\n${lines.map(({ startMs, endMs, text }) => `${timeOf(startMs, ".")} --> ${timeOf(endMs, ".")}\n${escaped(oneParagraph(text))}\n`).join("\n")}`
}

function timeOf(ms: number, point: string): string {
  const digits = (value: number, count: number) => String(value).padStart(count, "0")
  const [hours, minutes, seconds] = [Math.floor(ms / MS_PER_HOUR), Math.floor(ms % MS_PER_HOUR / MS_PER_MINUTE), Math.floor(ms % MS_PER_MINUTE / MS_PER_SECOND)]
  return `${digits(hours, 2)}:${digits(minutes, 2)}:${digits(seconds, 2)}${point}${digits(ms % MS_PER_SECOND, 3)}`
}

/** An empty line ends a subtitle in both files. */
function oneParagraph(text: string): string {
  return text.replace(/\s+/g, " ").trim()
}

/** What a web page would read as something else than text. */
function escaped(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
}
