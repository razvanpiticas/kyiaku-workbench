import { open, type FileHandle } from "node:fs/promises"

/** An MP4 is made of boxes, and a box of a length, a name and what is in it. A length of 1 says that the real one stands behind the name. */
const [BOX_HEAD, LONG_BOX_HEAD] = [8, 16]
const IS_LONG = 1
/** Behind the version and the flags of a box, whose larger version counts times in twice as many bytes. */
const BEHIND_VERSION = 4
const MS_PER_SECOND = 1000

/** When the pieces of one track are shown or heard, in the order they lie in the file. */
export interface TrackTimes {
  readonly kind: "Pictures" | "Sound"
  /** When each begins. */
  readonly beginMs: Float64Array
  /** When the last one ends, and none begins any more. */
  readonly endMs: number
}

/** Reads from the head of an MP4 when everything in it stands, without what it holds. It has to have been written in one go, as the engine does it. */
export async function tableOf(path: string): Promise<TrackTimes[]> {
  const file = await open(path, "r")
  try {
    const head = await headOf(file)
    return boxesIn(head).filter(({ name }) => name === "trak").flatMap(({ content }) => timesOf(content) ?? [])
  } finally {
    await file.close()
  }
}

async function headOf(file: FileHandle): Promise<Buffer> {
  const { size } = await file.stat()
  for (let at = 0; at < size;) {
    const { buffer } = await file.read(Buffer.alloc(LONG_BOX_HEAD), 0, LONG_BOX_HEAD, at)
    const [behindHead, length] = lengthAt(buffer, 0)
    if (nameAt(buffer, 0) === "moov") return (await file.read(Buffer.alloc(length - behindHead), 0, length - behindHead, at + behindHead)).buffer
    at += length
  }
  throw new Error("A film has no head")
}

/** Adds Content Light Level Information to the AV1 sample entry. The join writes the head last, so no media offsets move. */
export async function writeLight(path: string, light: { maxCll: number, maxFall: number }): Promise<void> {
  const file = await open(path, "r+")
  try {
    const head = await headOf(file)
    const { size } = await file.stat()
    const at = size - head.length - BOX_HEAD
    const { buffer } = await file.read(Buffer.alloc(BOX_HEAD), 0, BOX_HEAD, at)
    if (nameAt(buffer, 0) !== "moov" || buffer.readUInt32BE() !== head.length + BOX_HEAD) throw new Error("The film was not written with its head last")
    const boxes: Buffer[] = []
    let parent = head
    for (const name of ["trak", "mdia", "minf", "stbl", "stsd", "av01"]) {
      // stsd starts with a version, flags and a count before its entries.
      const [child] = within(name === "av01" ? parent.subarray(8) : parent, name)
      if (!child) throw new Error("The HDR film lacks its picture description")
      boxes.push(child)
      parent = child
    }
    const clli = Buffer.alloc(12)
    clli.writeUInt32BE(clli.length)
    clli.write("clli", 4, "latin1")
    clli.writeUInt16BE(light.maxCll, 8)
    clli.writeUInt16BE(light.maxFall, 10)
    for (const box of boxes) head.writeUInt32BE(box.length + BOX_HEAD + clli.length, box.byteOffset - head.byteOffset - BOX_HEAD)
    buffer.writeUInt32BE(head.length + BOX_HEAD + clli.length)
    const after = parent.byteOffset - head.byteOffset + parent.length
    const bytes = Buffer.concat([buffer, head.subarray(0, after), clli, head.subarray(after)])
    for (let sent = 0; sent < bytes.length;) {
      const { bytesWritten } = await file.write(bytes, sent, bytes.length - sent, at + sent)
      if (!bytesWritten) throw new Error("The film's head couldn't be written")
      sent += bytesWritten
    }
  } finally {
    await file.close()
  }
}

function timesOf(track: Buffer): TrackTimes | undefined {
  const [media] = within(track, "mdia")
  const [handler] = media ? within(media, "hdlr") : []
  const [head] = media ? within(media, "mdhd") : []
  const [table] = media ? within(media, "minf", "stbl") : []
  const kind = handler?.toString("latin1", BEHIND_VERSION + 4, BEHIND_VERSION + 8)
  if (!head || !table || kind !== "vide" && kind !== "soun") return undefined
  const perSecond = head.readUInt32BE(head[0] === 1 ? BEHIND_VERSION + 16 : BEHIND_VERSION + 8)
  const [lengths = Buffer.alloc(0)] = within(table, "stts")
  const [laterBy] = within(table, "ctts")
  const [edits] = within(track, "edts", "elst")
  const skipped = edits ? skippedBy(edits) : 0
  const steps = runsIn(lengths).flatMap(([count, length]) => Array.from({ length: count }, () => length))
  const later = laterBy ? runsIn(laterBy).flatMap(([count, by]) => Array.from({ length: count }, () => by)) : []
  const toMs = (time: number) => (time - skipped) * MS_PER_SECOND / perSecond
  let time = 0
  const beginMs = Float64Array.from(steps, (step, piece) => {
    const at = toMs(time + (later[piece] ?? 0))
    time += step
    return at
  })
  return { kind: kind === "vide" ? "Pictures" : "Sound", beginMs, endMs: beginMs.reduce((last, at, piece) => Math.max(last, at + (steps[piece] ?? 0) * MS_PER_SECOND / perSecond), 0) }
}

/** Pairs of a count and a value for so many pieces. How much later a piece is shown may be less than nothing. */
function runsIn(table: Buffer): (readonly [count: number, value: number])[] {
  return Array.from({ length: table.readUInt32BE(BEHIND_VERSION) }, (_, run) => [table.readUInt32BE(8 + run * 8), table.readInt32BE(12 + run * 8)] as const)
}

/** What a player leaves out at the beginning of a track. */
function skippedBy(edits: Buffer): number {
  const isLarge = edits[0] === 1
  if (edits.readUInt32BE(BEHIND_VERSION) !== 1) throw new Error("A track of a film was put together from several")
  return isLarge ? Number(edits.readBigInt64BE(16)) : edits.readInt32BE(12)
}

/** What is in the boxes of a name, down a way of names. */
function within(content: Buffer, name: string, ...further: string[]): Buffer[] {
  const found = boxesIn(content).filter(box => box.name === name).map(box => box.content)
  const [next, ...rest] = further
  return next === undefined ? found : found.flatMap(box => within(box, next, ...rest))
}

function boxesIn(content: Buffer): { readonly name: string, readonly content: Buffer }[] {
  const boxes: { name: string, content: Buffer }[] = []
  for (let at = 0; at + BOX_HEAD <= content.length;) {
    const [behindHead, length] = lengthAt(content, at)
    boxes.push({ name: nameAt(content, at), content: content.subarray(at + behindHead, at + length) })
    at += length
  }
  return boxes
}

const nameAt = (bytes: Buffer, at: number): string => bytes.toString("latin1", at + 4, at + BOX_HEAD)

function lengthAt(bytes: Buffer, at: number): readonly [behindHead: number, length: number] {
  const short = bytes.readUInt32BE(at)
  const [behindHead, length] = short === IS_LONG ? [LONG_BOX_HEAD, Number(bytes.readBigUInt64BE(at + BOX_HEAD))] : [BOX_HEAD, short]
  if (length < behindHead) throw new Error("A film's head breaks off")
  return [behindHead, length]
}
