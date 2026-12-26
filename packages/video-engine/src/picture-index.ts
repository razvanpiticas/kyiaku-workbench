import { readFile, writeFile } from "node:fs/promises"

import { z } from "zod"

import { lengthBytesIn, RecordingReader, unitsBehindLengths } from "./flv-reader.ts"
import { saysFullRange } from "./h264-sps.ts"
import { beginsPicture, isSlice, kindOf, UNIT } from "./h264-units.ts"
import type { JobInput } from "./jobs.ts"
import { opened } from "./open-recording.ts"
import { runProgram } from "./run-program.ts"
import { whole } from "./sound-levels.ts"
import type { Tools } from "./tools.ts"

/** Every chip decodes them. The others hold more colours, more bits or halves of pictures. */
const PROFILES: ReadonlySet<string> = new Set(["Constrained Baseline", "Main", "High"])
const [SQUARE, NOT_SAID] = ["1:1", "0:1"]
/** From so many rows on, players take pictures that say nothing of their colours for BT.709. */
const BT709_FROM_ROWS = 720
/** What a player shows like BT.709. The twin has another name only, and the third is what screens are made for. */
const CURVES: ReadonlySet<string> = new Set(["bt709", "smpte170m", "iec61966-2-1"])

/** What the index says of a picture: whether a copied run can begin with it, and end behind it. */
export const [CAN_BEGIN, CAN_END] = [1, 2] as const
/** Above both: how many pictures that are shown later are decoded before it. */
const HELD_BACK_FROM_BIT = 2
/** No encoder may hold back more. */
export const MOST_HELD_BACK = 16
/** The index holds a time, a size and marks for each picture, all of one kind together. */
const [TIME_BYTES, SIZE_BYTES, MARK_BYTES] = [8, 4, 1]

const word = z.string().transform(said => said === "unknown" ? undefined : said).optional()
const pictureSchema = z.object({
  codec_name: z.string(), profile: word, pix_fmt: word, height: z.int(), sample_aspect_ratio: word, field_order: word,
  color_range: word, color_space: word, color_primaries: word, color_transfer: word,
  side_data_list: z.array(z.object({ rotation: z.number().optional() })).optional(),
})
const probeSchema = z.object({ streams: z.array(pictureSchema) })
const SHOWN = "stream=codec_name,profile,pix_fmt,height,sample_aspect_ratio,field_order,color_range,color_space,color_primaries,color_transfer:stream_side_data=rotation"

/** The pictures of a recording in the order they are shown. */
export interface PictureIndex {
  readonly timesMs: Float64Array
  readonly bytes: Uint32Array
  readonly marks: Uint8Array
}

/** Both sets that describe the pictures of a recording. */
export interface RecordingSets {
  readonly sequence: Buffer
  readonly picture: Buffer
  /** How many bytes stand for the length of each unit. */
  readonly lengthBytes: number
}

/** One picture, in the order they are decoded. */
interface Decoded {
  readonly atMs: number
  readonly bytes: number
  readonly isWhole: boolean
}

/** What of a recording can't stand in a film beside other pictures. */
class NotCopied extends Error {}

/**
 * Looks through a recording once: when each picture is shown, how large it is, and where a run of them can be taken out as they
 * are. False when nothing of it can stand beside the pictures of other encoders, and then nothing is written.
 */
export async function writePictureIndex({ path, file, sets }: JobInput<"pictures">, tools: Tools, signal: AbortSignal): Promise<boolean> {
  if (!await isOfOneKind(path, tools, signal)) return false
  const reader = new RecordingReader(path, tools, signal)
  try {
    const { described, pictures } = await readAll(reader)
    const index = indexOf(pictures)
    await whole([sets, file], async ([setsPart, filePart]) => {
      await writeFile(setsPart, described)
      await writeFile(filePart, Buffer.concat([index.timesMs, index.bytes, index.marks].map(({ buffer }) => new Uint8Array(buffer))))
    })
    return true
  } catch (error) {
    if (error instanceof NotCopied) return false
    throw error
  } finally {
    await reader.stop()
  }
}

/** @param file What `writePictureIndex` wrote. */
export function pictureIndexIn(file: Uint8Array): PictureIndex {
  const count = file.length / (TIME_BYTES + SIZE_BYTES + MARK_BYTES)
  if (!Number.isInteger(count)) throw new Error("The index of a recording's pictures breaks off")
  // Numbers of several bytes can't begin just anywhere.
  const { buffer } = Uint8Array.from(file)
  return { timesMs: new Float64Array(buffer, 0, count), bytes: new Uint32Array(buffer, count * TIME_BYTES, count), marks: new Uint8Array(buffer, count * (TIME_BYTES + SIZE_BYTES), count) }
}

export async function readPictureIndex(file: string): Promise<PictureIndex> {
  return pictureIndexIn(await readFile(file))
}

export const heldBackIn = (marks: number): number => marks >> HELD_BACK_FROM_BIT

/**
 * The sets out of what describes the pictures of a file (ISO/IEC 14496-15, 5.3.3.1). Nothing unless there is one of each: a
 * recording with more changed its encoder, or may do so.
 */
export function setsIn(described: Buffer): RecordingSets | undefined {
  const sequence = listAt(described, 5, 0x1f)
  const picture = listAt(described, sequence.end, 0xff)
  const [oneSequence, ...otherSequences] = sequence.sets
  const [onePicture, ...otherPictures] = picture.sets
  if (!oneSequence || !onePicture || otherSequences.length + otherPictures.length > 0) return undefined
  return { sequence: oneSequence, picture: onePicture, lengthBytes: lengthBytesIn(described) }
}

/** What the file says of its pictures before any is read. */
async function isOfOneKind(path: string, tools: Tools, signal: AbortSignal): Promise<boolean> {
  const { output } = await runProgram({ file: tools.ffprobe, args: ["-v", "error", "-print_format", "json", "-select_streams", "V:0", "-show_entries", SHOWN, ...opened(path)], folder: tools.folder }, signal)
  const [said] = probeSchema.parse(JSON.parse(output.toString("utf8"))).streams
  if (!said) return false
  const { color_space: matrix, color_primaries: primaries, color_transfer: curve, sample_aspect_ratio: shape = NOT_SAID } = said
  return said.codec_name === "h264" && PROFILES.has(said.profile ?? "") && said.pix_fmt === "yuv420p" && (shape === SQUARE || shape === NOT_SAID)
    && (said.field_order ?? "progressive") === "progressive" && !(said.side_data_list ?? []).some(({ rotation }) => rotation)
    && (said.color_range ?? "tv") === "tv" && (matrix === undefined ? said.height >= BT709_FROM_ROWS : matrix === "bt709")
    && (primaries ?? "bt709") === "bt709" && (curve === undefined || CURVES.has(curve))
}

async function readAll(reader: RecordingReader): Promise<{ readonly described: Buffer, readonly pictures: readonly Decoded[] }> {
  const first = await reader.next()
  const sets = first?.kind === "Head" ? setsIn(first.described) : undefined
  if (first?.kind !== "Head" || !sets || saysFullRange(sets.sequence)) throw new NotCopied("Its pictures aren't described by one set of each kind")
  const pictures: Decoded[] = []
  for (let tag = await reader.next(); tag; tag = await reader.next()) {
    if (tag.kind === "Head") {
      if (tag.described.equals(first.described)) continue
      throw new NotCopied("It changes its format midway")
    }
    const units = unitsBehindLengths(tag.units, sets.lengthBytes)
    if (units.some(unit => isOther(unit, sets))) throw new NotCopied("It changes its format midway")
    const begun = units.filter(beginsPicture)
    if (begun.length !== 1) throw new NotCopied("Its pictures come in halves")
    pictures.push({ atMs: tag.atMs, bytes: tag.units.length, isWhole: units.filter(isSlice).every(unit => kindOf(unit) === UNIT.wholeSlice) })
  }
  return { described: Buffer.from(first.described), pictures }
}

/** Encoders repeat their sets between the pictures. */
function isOther(unit: Buffer, { sequence, picture }: RecordingSets): boolean {
  const kind = kindOf(unit)
  return kind === UNIT.sequenceSet && !unit.equals(sequence) || kind === UNIT.pictureSet && !unit.equals(picture)
}

function indexOf(pictures: readonly Decoded[]): PictureIndex {
  const shown = pictures.map((picture, decoded) => ({ ...picture, decoded })).toSorted((one, other) => one.atMs - other.atMs)
  if (shown.some(({ atMs }, place) => atMs === shown[place - 1]?.atMs)) throw new NotCopied("Two of its pictures stand at one moment")
  const places = new Uint32Array(shown.length)
  for (const [place, { decoded }] of shown.entries()) places[decoded] = place
  const marks = new Uint8Array(shown.length)
  let [highest, isClosed] = [-1, true]
  for (const [decoded, place] of places.entries()) {
    // Everything before it was shown, and so is everything after it later than it.
    const isBegin = isClosed && place === decoded && pictures[decoded]?.isWhole === true
    const heldBack = Math.max(0, decoded - place)
    if (heldBack > MOST_HELD_BACK) throw new NotCopied("Its pictures stand in no order that an encoder writes")
    marks[place] = (marks[place] ?? 0) | (isBegin ? CAN_BEGIN : 0) | heldBack << HELD_BACK_FROM_BIT
    highest = Math.max(highest, place)
    // So many pictures are there now, and they are the first ones that are shown.
    isClosed = highest === decoded
    if (isClosed) marks[highest] = (marks[highest] ?? 0) | CAN_END
  }
  return { timesMs: Float64Array.from(shown, ({ atMs }) => atMs), bytes: Uint32Array.from(shown, ({ bytes }) => bytes), marks }
}

/** Sets behind their count, each behind its length. */
function listAt(described: Buffer, at: number, countBits: number): { readonly sets: readonly Buffer[], readonly end: number } {
  const sets: Buffer[] = []
  let end = at + 1
  for (let left = (described[at] ?? 0) & countBits; left > 0; left -= 1) {
    const from = end + 2
    end = from + described.readUInt16BE(end)
    sets.push(described.subarray(from, end))
  }
  return { sets, end }
}
