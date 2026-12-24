export interface ByteRange {
  readonly start: number
  /** The last byte, not the one after it. */
  readonly end: number
}

const RANGE = /^bytes=(\d*)-(\d*)$/

/**
 * What a `Range` header asks of a file: nothing without one, or with one that isn't understood, which is answered with the
 * whole file.
 */
export function byteRange(header: string | null, size: number): ByteRange | "Unsatisfiable" | undefined {
  const [, from = "", to = ""] = RANGE.exec(header?.trim() ?? "") ?? []
  if (from === "" && to === "") return undefined
  // Without a beginning it is the last so many bytes.
  const start = from === "" ? Math.max(0, size - Number(to)) : Number(from)
  const end = from === "" || to === "" ? size - 1 : Math.min(size - 1, Number(to))
  return start < size && start <= end ? { start, end } : "Unsatisfiable"
}
