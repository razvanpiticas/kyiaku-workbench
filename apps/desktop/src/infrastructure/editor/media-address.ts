import { randomBytes } from "node:crypto"
import { createReadStream } from "node:fs"
import { stat } from "node:fs/promises"
import { extname } from "node:path"
import { Readable } from "node:stream"
import type { ReadableStream as NodeStream } from "node:stream/web"

import { MEDIA_SCHEME, cleaningStrengthSchema, lookFileSchema } from "@workbench/contracts"
import type { Session } from "electron"

import type { AgentLooks } from "../../application/editor/agent-looks.ts"
import type { AgentSight } from "../../application/editor/agent-sight.ts"
import type { MadeSounds } from "../../application/editor/made-sounds.ts"
import type { CopiedRecordings } from "../../application/editor/copied-recordings.ts"
import type { Copies, CopyKind } from "../../application/editor/copies.ts"
import type { Exports } from "../../application/editor/exports.ts"
import type { FileEnding, HeardFile, LocalFile, RecordingFile } from "../../application/editor/file-kinds.ts"
import type { LocalFiles } from "../../application/editor/local-files.ts"
import type { MakingAhead } from "../../application/editor/making-ahead.ts"
import { FullDisk } from "../../application/editor/video-engine.ts"
import type { VoiceCleaning } from "../../application/editor/voice-cleaning.ts"
import { safeCause } from "../safe-cause.ts"
import { byteRange } from "./byte-range.ts"
import type { ProjectPictures } from "./project-pictures.ts"
import type { Measure, RecordingCache } from "./recording-cache.ts"
import type { SavedPictures } from "./saved-pictures.ts"

const JPEG = "image/jpeg"
/** What the files of the founder are, by the endings of every kind. */
const FILE_TYPES: Readonly<Record<FileEnding, string>> = {
  mp4: "video/mp4", mov: "video/quicktime", mkv: "video/x-matroska", webm: "video/webm",
  png: "image/png", jpg: JPEG, jpeg: JPEG, webp: "image/webp",
  svg: "image/svg+xml", gif: "image/gif", apng: "image/apng", avif: "image/avif",
  mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", ogg: "audio/ogg", flac: "audio/flac",
  ttf: "font/ttf", otf: "font/otf", woff: "font/woff", woff2: "font/woff2",
  glb: "model/gltf-binary", gltf: "model/gltf+json", obj: "model/obj", usdz: "model/vnd.usdz+zip", hdr: "image/vnd.radiance", exr: "image/x-exr", ktx2: "image/ktx2",
  js: "text/javascript", mjs: "text/javascript", cjs: "text/javascript", wasm: "application/wasm",
  json: "application/json", cube: "text/plain", csv: "text/csv", bin: "application/octet-stream",
}
const BYTES = "application/octet-stream"
const KEY = /^[0-9a-f]{32}$/
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const NUMBER = /^\d{1,9}$/
/** A project's picture. */
const PICTURE_LIMIT = 200_000
/** A picture that is pasted: a larger one is better kept as a file of the founder's own. The page says so before it sends it. */
const PASTED_LIMIT = 50_000_000
/** One picture for an agent. */
const LOOK_LIMIT = 1_000_000
/** What the page asks for is still being made. It may ask again. */
const NOT_YET = 503
/** The disk is full, so what the page asks for can't be made before something goes. */
const NO_ROOM = 507
const FAULT = 500
const TOO_LARGE = 413
const NO_JPEG = 415
const JPEG_START = [0xff, 0xd8]
/** One piece that is read from a file, and how much of it may wait for a page that is busy. */
const PIECE_BYTES = 1024 * 1024
const WAITING_BYTES = 4 * PIECE_BYTES

/** Electron names who asked. Unlike the referrer, no page can change that. */
type MediaRequest = Request & { readonly initiatorOrigin?: string }

interface MediaAddressDependencies {
  readonly stills: Pick<SavedPictures, "take" | "left">
  /** The only origin whose pages are answered. */
  readonly origin: string
  /** True while the product confirms the member. */
  readonly admits: () => boolean
  readonly files: Pick<LocalFiles, "open" | "openRecording" | "find" | "paste" | "takeFromLook">
  readonly cache: RecordingCache
  readonly copies: Pick<Copies, "part">
  readonly copied: Pick<CopiedRecordings, "picturesOf">
  readonly voices: Pick<VoiceCleaning, "read">
  readonly exports: Pick<Exports, "take">
  readonly looks: Pick<AgentLooks, "take">
  readonly sight: Pick<AgentSight, "take">
  readonly madeSounds: Pick<MadeSounds, "read">
  readonly pictures: ProjectPictures
  readonly ahead: Pick<MakingAhead, "part">
}

type Answer = (parts: readonly string[], request: MediaRequest, view: object) => Promise<Response>

/**
 * Where the product's page reads the files that the founder added: `kyiaku-media://<key>/<what>/…`. Each page gets a key of
 * its own that ends with it. Whatever isn't for the one who asks looks as if it weren't there.
 */
export class MediaAddress {
  readonly #deps: MediaAddressDependencies
  /** The key of the page that each view shows. */
  readonly #keys = new Map<object, string>()
  /** Every browser storage whose pages are answered. */
  readonly #served = new Set<Session>()

  constructor(deps: MediaAddressDependencies) {
    this.#deps = deps
  }

  /** Answers the pages of one browser storage from now on. */
  serve(storage: Session): void {
    if (this.#served.has(storage)) return
    this.#served.add(storage)
    storage.protocol.handle(MEDIA_SCHEME, request => this.answer(request))
  }

  stop(): void {
    for (const { protocol } of this.#served) protocol.unhandle(MEDIA_SCHEME)
    this.#served.clear()
  }

  /** A new address for the page that a view shows now. The one before it is worth nothing any more. */
  open(view: object): string {
    const key = randomBytes(16).toString("hex")
    this.#keys.set(view, key)
    return `${MEDIA_SCHEME}://${key}`
  }

  /** The view went on to another page, or is gone. */
  close(view: object): void {
    this.#deps.stills.left(view)
    this.#keys.delete(view)
  }

  async answer(request: MediaRequest): Promise<Response> {
    const { origin, admits } = this.#deps
    if (request.initiatorOrigin !== origin || !admits() || !URL.canParse(request.url)) return nothing()
    const { host, pathname } = new URL(request.url)
    const [, what = "", ...parts] = pathname.split("/")
    const run = Object.hasOwn(this.#answers, what) ? this.#answers[what] : undefined
    const view = [...this.#keys].find(([, key]) => key === host)?.[0]
    if (!KEY.test(host) || !view || !run) return nothing()
    // A page asks whether it may send something before it does.
    const response = request.method === "OPTIONS" ? new Response(null, { status: 204 }) : await run(parts, request, view).catch((error: unknown) => {
      console.error(`the video editor's file "${what}" failed: ${safeCause(error)}`)
      return new Response(null, { status: error instanceof FullDisk ? NO_ROOM : FAULT })
    })
    response.headers.set("access-control-allow-origin", origin)
    response.headers.set("access-control-allow-methods", "GET, PUT, POST")
    response.headers.set("access-control-allow-headers", "content-type, range")
    response.headers.set("access-control-expose-headers", "accept-ranges, content-length, content-range")
    response.headers.set("x-content-type-options", "nosniff")
    return response
  }

  readonly #answers: Readonly<Partial<Record<string, Answer>>> = {
    made: async ([key = "", ...rest], request) => {
      if (request.method !== "GET" || rest.length || !/^[0-9a-f]{64}$/.test(key)) return nothing()
      const file = this.#deps.madeSounds.read("made", key, 0)
      return file ? stream(file, "audio/wav", request) : nothing()
    },
    bands: async ([id = "", track = "", cleaned, ...rest], request) => {
      const strength = cleaningStrengthSchema.optional().safeParse(cleaned)
      if (request.method !== "GET" || rest.length || !NUMBER.test(track) || !strength.success) return nothing()
      const file = this.#deps.madeSounds.read("bands", id, Number(track), strength.data)
      return file ? stream(file, BYTES, request) : nothing()
    },
    beats: async ([id = "", ...rest], request) => {
      if (request.method !== "GET" || rest.length) return nothing()
      const file = this.#deps.madeSounds.read("beats", id, 0)
      return file ? stream(file, "application/json", request) : nothing()
    },
    part: async ([key = "", ...rest], request) => {
      if (rest.length || request.method !== "GET" || !/^[0-9a-f]{64}$/.test(key)) return nothing()
      const { host } = new URL(request.url)
      const page = [...this.#keys].find(([, address]) => address === host)?.[0]
      const path = page && this.#deps.ahead.part(page, key)
      return path?.endsWith(".h264") ? stream(path, "video/h264", request) : nothing()
    },
    recording: async ([id = "", ...rest], request) => {
      const file = rest.length === 0 && request.method === "GET" ? await this.#open(id) : undefined
      if (!file) return nothing()
      const path = file.kind === "Sound" ? await this.#deps.cache.readable(file) : file.path
      return stream(path, typeOf(path === file.path ? file.name : path), request)
    },
    /** A picture without a place on the disk, from the page that it was pasted into. */
    pasted: async ({ length }, { method, url, body }) => {
      const name = new URL(url).searchParams.get("name")
      if (length > 0 || method !== "POST" || !body || name === null || name === "") return nothing()
      const bytes = await upTo(PASTED_LIMIT, body)
      return bytes ? Response.json(await this.#deps.files.paste(name, bytes)) : new Response(null, { status: TOO_LARGE })
    },
    /** A file of a look, from the page that reads it at Benevox. It is written as it comes, never held whole. */
    "look-file": async ({ length }, { method, url, body }) => {
      const asked = lookFileSchema.safeParse(Object.fromEntries(new URL(url).searchParams))
      if (length > 0 || method !== "POST" || !body || !asked.success) return nothing()
      return Response.json(await this.#deps.files.takeFromLook(asked.data, body as unknown as AsyncIterable<Uint8Array>))
    },
    still: async ([id = "", atMs = "", ...rest], request) => {
      const file = rest.length === 0 && request.method === "GET" && NUMBER.test(atMs) ? await this.#openRecording(id) : undefined
      return file ? stream(await this.#deps.cache.still(file, Number(atMs)), JPEG, request) : nothing()
    },
    /** Which pictures a recording has, and where a film can take a run of them as they are. Without any it answers that there is nothing. */
    pictures: async ([id = "", ...rest], request) => {
      const file = rest.length === 0 && request.method === "GET" ? await this.#openRecording(id) : undefined
      if (!file) return nothing()
      const pictures = await this.#deps.copied.picturesOf(file)
      return pictures ? stream(pictures.index, BYTES, request) : new Response(null, { status: 204 })
    },
    copy: async ([id = "", kind = "", part = "", ...rest], request) => {
      const file = rest.length === 0 && request.method === "GET" && isCopyKind(kind) && NUMBER.test(part) ? await this.#openRecording(id) : undefined
      if (!file || !isCopyKind(kind)) return nothing()
      const path = await this.#deps.copies.part(file, kind, Number(part))
      if (path === "NotYet") return new Response(null, { status: NOT_YET })
      return path === undefined ? nothing() : stream(path, typeOf(path), request)
    },
    voice: async ([id = "", track = "", asked = "", ...rest], request) => {
      const { success, data: strength } = cleaningStrengthSchema.safeParse(asked)
      const file = rest.length === 0 && request.method === "GET" && success && NUMBER.test(track) ? await this.#openRecording(id) : undefined
      if (!file || !success || !hasSound(file, Number(track))) return nothing()
      const path = await this.#deps.voices.read(file, Number(track), strength)
      if (path === "NotYet") return new Response(null, { status: NOT_YET })
      return path === undefined ? nothing() : stream(path, typeOf(path), request)
    },
    levels: (parts, request) => this.#measured("levels", parts, request),
    loudness: (parts, request) => this.#measured("loudness", parts, request),
    stretch: async ([id = "", index = "", ...rest], { method, url, body }) => {
      // An older page doesn't say where a piece begins in its stretch.
      const at = new URL(url).searchParams.get("at") ?? undefined
      if (rest.length > 0 || method !== "POST" || !body || !ID.test(id) || !NUMBER.test(index) || at !== undefined && !NUMBER.test(at)) return nothing()
      return await this.#deps.exports.take(id, Number(index), body, at === undefined ? undefined : Number(at)) ? new Response(null, { status: 204 }) : nothing()
    },
    picture: async ([request = "", ...rest], { method, body }, view) => {
      if (rest.length || method !== "POST" || !body || !ID.test(request)) return nothing()
      return await this.#deps.stills.take(view, request, body) ? new Response(null, { status: 204 }) : nothing()
    },
    sight: async ([request = "", place = "", ...rest], { method, body }) => {
      if (rest.length || method !== "POST" || !body || !ID.test(request) || !NUMBER.test(place)) return nothing()
      return await this.#deps.sight.take(request, Number(place), body) ? new Response(null, { status: 204 }) : nothing()
    },
    look: async ([request = "", place = "", ...rest], { method, body }) => {
      if (rest.length > 0 || method !== "POST" || !body || !ID.test(request) || !NUMBER.test(place)) return nothing()
      const picture = await jpegUpTo(LOOK_LIMIT, body)
      if (typeof picture === "number") return new Response(null, { status: picture })
      return this.#deps.looks.take(request, Number(place), picture) ? new Response(null, { status: 204 }) : nothing()
    },
    project: async ([project = "", ...rest], request) => {
      if (rest.length > 0 || !ID.test(project)) return nothing()
      if (request.method === "PUT") return this.#keepPicture(project, request)
      const picture = request.method === "GET" ? await this.#deps.pictures.read(project) : undefined
      return picture ? new Response(picture, { headers: { "content-type": JPEG, "cache-control": "no-store" } }) : nothing()
    },
  }

  async #measured(what: Measure, [id = "", track = "", asked, ...rest]: readonly string[], request: MediaRequest): Promise<Response> {
    const { files, cache } = this.#deps
    const file = rest.length === 0 && request.method === "GET" && ID.test(id) && NUMBER.test(track) ? await files.find(id) : undefined
    if (!file || (file.kind !== "Recording" && file.kind !== "Sound") || !hasSound(file, Number(track))) return nothing()
    if (asked !== undefined) {
      const { success, data: strength } = cleaningStrengthSchema.safeParse(asked)
      const ofVoice = success ? await cache.measuredVoice(what, file, Number(track), strength) : undefined
      return ofVoice === undefined ? nothing() : stream(ofVoice, BYTES, request)
    }
    // What was measured is still shown while the file isn't where it was.
    const measured = await cache.keptMeasure(what, file, Number(track)) ?? (await files.open(id) && await cache.measured(what, file, Number(track)))
    return measured === undefined ? nothing() : stream(measured, BYTES, request)
  }

  async #open(id: string): Promise<LocalFile | undefined> {
    return ID.test(id) ? this.#deps.files.open(id) : undefined
  }

  async #openRecording(id: string): Promise<RecordingFile | undefined> {
    return ID.test(id) ? this.#deps.files.openRecording(id) : undefined
  }

  async #keepPicture(project: string, request: Request): Promise<Response> {
    const picture = await jpegUpTo(PICTURE_LIMIT, request.body)
    if (typeof picture === "number") return new Response(null, { status: picture })
    await this.#deps.pictures.write(project, picture)
    return new Response(null, { status: 204 })
  }
}

export function typeOf(path: string): string {
  const ending = extname(path).slice(1).toLowerCase()
  return isKnownEnding(ending) ? FILE_TYPES[ending] : BYTES
}

function isKnownEnding(ending: string): ending is FileEnding {
  return Object.hasOwn(FILE_TYPES, ending)
}

function hasSound({ facts: { soundTracks } }: HeardFile, track: number): boolean {
  return soundTracks.some(({ index }) => index === track)
}

function isCopyKind(kind: string): kind is CopyKind {
  return kind === "Play" || kind === "Full" || kind === "Hdr"
}

function nothing(): Response {
  return new Response(null, { status: 404 })
}

/** The bytes of a file, or the part of it that the page asked for. */
export async function stream(path: string, type: string, request: Request): Promise<Response> {
  const { size } = await stat(path)
  const range = byteRange(request.headers.get("range"), size)
  if (range === "Unsatisfiable") return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } })
  const { start, end } = range ?? { start: 0, end: size - 1 }
  const headers = {
    "content-type": type, "content-length": String(end - start + 1), "accept-ranges": "bytes", "cache-control": "no-store",
    ...range && { "content-range": `bytes ${start}-${end}/${size}` },
  }
  if (size === 0) return new Response(null, { headers })
  const bytes = createReadStream(path, { start, end, highWaterMark: PIECE_BYTES, signal: request.signal })
  // A page that has what it needs ends the request, and the file is closed with it.
  bytes.on("error", () => undefined)
  const body = Readable.toWeb(bytes, { strategy: new ByteLengthQueuingStrategy({ highWaterMark: WAITING_BYTES }) }) as NodeStream<Uint8Array>
  return new Response(body as unknown as ReadableStream<Uint8Array>, { status: range ? 206 : 200, headers })
}

/** A picture that was sent, or the status that says why it isn't taken. */
async function jpegUpTo(limit: number, body: Request["body"]): Promise<Uint8Array | typeof TOO_LARGE | typeof NO_JPEG> {
  const picture = await upTo(limit, body)
  if (!picture) return TOO_LARGE
  return JPEG_START.every((byte, index) => picture[index] === byte) ? picture : NO_JPEG
}

/** Everything that was sent, or nothing when it is more than allowed. */
async function upTo(limit: number, body: Request["body"]): Promise<Uint8Array | undefined> {
  const pieces: Uint8Array[] = []
  let size = 0
  for await (const piece of body ?? []) {
    size += piece.length
    if (size > limit) return undefined
    pieces.push(piece)
  }
  return Buffer.concat(pieces)
}
