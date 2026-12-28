import type { LocalFile as AnsweredFile } from "@workbench/contracts"
import { beforeEach, describe, expect, test, vi } from "vitest"

import { KINDS_FOR, type LocalFile } from "./file-kinds.ts"
import { LocalFiles } from "./local-files.ts"
import { UnusableRecording, type PictureFacts, type RecordingFacts, type SoundFacts } from "./video-engine.ts"

const FINGERPRINT = "a".repeat(64)
const OTHER = "b".repeat(64)
const facts = (fingerprint = FINGERPRINT, lengthMs = 94_000): RecordingFacts => ({
  fingerprint, sizeBytes: 214_000_000, lengthMs, width: 1920, height: 1080, frameRate: 30, rotation: 0, isHdr: false, isCutOff: false, soundTracks: [{ index: 0, name: "Microphone" }],
})

const picture = (fingerprint: string): PictureFacts => ({ fingerprint, sizeBytes: 48_213 })
const song = (fingerprint: string): SoundFacts => ({ fingerprint, sizeBytes: 4_368_000, lengthMs: 182_000, soundTracks: [{ index: 0, name: null }] })
const RECORDING = ["Recording"] as const

/** The files on the computer: when each last changed, and what it holds or why it can't be used. */
let disk: Map<string, { readonly changedAtMs: number, readonly holds: RecordingFacts | PictureFacts | SoundFacts | "NoPicture" | "CantBeRead" }>
/** What the clock says. */
let nowMs: number
let kept: readonly LocalFile[]
let freeBytes: number
const changed = vi.fn()
const untrimmed = vi.fn<(error: unknown) => void>()

function open(): LocalFiles {
  let last = 0
  const holds = (path: string) => {
    const file = disk.get(path)
    if (!file) throw new Error(`Nothing is at ${path}`)
    return file.holds
  }
  const read = <Facts,>(path: string) => {
    const found = holds(path)
    return typeof found === "string" ? Promise.reject(new UnusableRecording(found)) : Promise.resolve(found as Facts)
  }
  return new LocalFiles({
    list: { read: () => Promise.resolve(kept), write: files => { kept = files; return Promise.resolve() } },
    disk: {
      nameOf: path => path.slice(path.lastIndexOf("/") + 1),
      look: path => {
        const file = disk.get(path)
        return Promise.resolve(file && { changedAtMs: file.changedAtMs, sizeBytes: typeof file.holds === "string" ? 1 : file.holds.sizeBytes })
      },
      fingerprint: path => {
        const found = holds(path)
        return Promise.resolve(typeof found === "string" ? OTHER : found.fingerprint)
      },
    },
    pasted: {
      keep: (name, bytes) => {
        const path = `/pasted/${name}`
        disk.set(path, { changedAtMs: 1, holds: bytes.length === 0 ? "CantBeRead" : picture(String.fromCharCode(...bytes)) })
        return Promise.resolve({ path, takeBack: () => { disk.delete(path); return Promise.resolve() } })
      },
    },
    looks: {
      missingFor: bytes => Promise.resolve(Math.max(0, bytes - freeBytes)),
      keep: async ({ name }, body) => {
        const path = `/looks/${name}`
        let fingerprint = ""
        for await (const piece of body) fingerprint += new TextDecoder().decode(piece)
        if (fingerprint === "") return undefined
        disk.set(path, { changedAtMs: 1, holds: picture(fingerprint) })
        return { path, takeBack: () => { disk.delete(path); return Promise.resolve() } }
      },
      holds: path => path.startsWith("/looks/"),
      used: () => Promise.resolve(),
      trim: () => Promise.reject(new Error("Another program holds a file there.")),
    },
    engine: { read: path => read<RecordingFacts>(path), readPicture: path => read<PictureFacts>(path), readSound: path => read<SoundFacts>(path) },
    newId: () => `id-${++last}`,
    now: () => nowMs,
    changed,
    untrimmed,
  })
}

beforeEach(() => {
  disk = new Map([["/videos/week.mkv", { changedAtMs: 1, holds: facts() }]])
  kept = []
  nowMs = 1_000
  freeBytes = 1_000_000
  changed.mockClear()
  untrimmed.mockClear()
})

describe("adding a recording", () => {
  test("answers its facts and an id, never where it is, and the same file keeps its id under another name", async () => {
    const files = open()
    const added = await files.add("/videos/week.mkv", RECORDING)
    expect(added).toEqual({ ok: true, value: { kind: "Video", id: "id-1", fileName: "week.mkv", ...facts() } satisfies AnsweredFile })
    disk.set("/desktop/copy.MKV", { changedAtMs: 2, holds: facts() })
    expect(await files.add("/desktop/copy.MKV", RECORDING)).toMatchObject({ value: { id: "id-1", fileName: "copy.MKV" } })
    expect(JSON.stringify([added, await files.here([FINGERPRINT])])).not.toContain("/videos")
    expect(kept).toHaveLength(1)
    expect(changed).toHaveBeenCalledTimes(2)
  })

  test("two at once are both kept", async () => {
    disk.set("/videos/second.mp4", { changedAtMs: 1, holds: facts(OTHER) })
    const files = open()
    await Promise.all([files.add("/videos/week.mkv", RECORDING), files.add("/videos/second.mp4", RECORDING)])
    expect(kept).toHaveLength(2)
  })

  test.each([
    ["notes.pdf", facts(), "NotAVideo"],
    ["week.mkv.txt", facts(), "NotAVideo"],
    ["song.mp4", "NoPicture", "NoPicture"],
    ["damaged.mp4", "CantBeRead", "CantBeRead"],
    ["gone.mp4", undefined, "CantBeRead"],
  ] as const)("%s is refused by its name, and nothing is kept", async (name, holds, code) => {
    if (holds) disk.set(`/videos/${name}`, { changedAtMs: 1, holds })
    expect(await open().add(`/videos/${name}`, RECORDING)).toEqual({ ok: false, problem: { code, fileName: name } })
    expect(kept).toEqual([])
  })
})

describe("the other files of a video", () => {
  test("are what their names say, among what they are for, and none is answered with its place", async () => {
    disk = new Map([
      ["/art/Logo.PNG", { changedAtMs: 1, holds: picture("l".repeat(64)) }], ["/art/tour.mp4", { changedAtMs: 1, holds: facts() }],
      ["/art/quiet-morning.m4a", { changedAtMs: 1, holds: song("q".repeat(64)) }], ["/art/half.webp", { changedAtMs: 1, holds: "CantBeRead" }],
    ])
    const files = open()
    const added = [await files.add("/art/Logo.PNG", KINDS_FOR.PictureOrClip), await files.add("/art/tour.mp4", KINDS_FOR.PictureOrClip), await files.add("/art/quiet-morning.m4a", KINDS_FOR.Music)]
    expect(added).toEqual([
      { ok: true, value: { kind: "Picture", id: "id-1", fileName: "Logo.PNG", ...picture("l".repeat(64)) } },
      { ok: true, value: { kind: "Video", id: "id-2", fileName: "tour.mp4", ...facts() } },
      { ok: true, value: { kind: "Sound", id: "id-3", fileName: "quiet-morning.m4a", ...song("q".repeat(64)) } },
    ])
    expect(await files.add("/art/Logo.PNG", KINDS_FOR.Music)).toEqual({ ok: false, problem: { code: "NotUsable", fileName: "Logo.PNG" } })
    expect(await files.add("/art/plan.docx", KINDS_FOR.Anything)).toEqual({ ok: false, problem: { code: "NotUsable", fileName: "plan.docx" } })
    expect(await files.add("/art/half.webp", KINDS_FOR.PictureOrClip)).toEqual({ ok: false, problem: { code: "CantBeRead", fileName: "half.webp" } })
    // Every kind is found again by what it holds, and only a recording is given to whoever works on those.
    expect(await files.here(["l".repeat(64), FINGERPRINT])).toEqual({ ["l".repeat(64)]: { id: "id-1", isMissing: false }, [FINGERPRINT]: { id: "id-2", isMissing: false } })
    expect(await files.open("id-3")).toMatchObject({ path: "/art/quiet-morning.m4a" })
    expect(await files.openRecording("id-3")).toBeUndefined()
    expect(JSON.stringify([added, await files.usedBefore(["Music"], 4)])).not.toContain("/art")
  })

  test("that were used before come with the last used first, without those that are gone and for their own use only", async () => {
    for (const name of ["a", "b", "c", "d"]) disk.set(`/art/${name}.png`, { changedAtMs: 1, holds: picture(name.repeat(64)) })
    const files = open()
    for (const name of ["a", "b", "c", "d"]) await files.add(`/art/${name}.png`, KINDS_FOR.PictureOrClip)
    await files.add("/videos/week.mkv", RECORDING)
    for (const id of ["id-1", "id-2", "id-3", "id-5", "id-1"]) {
      nowMs += 1
      await files.used(id, id === "id-3" ? "Camera" : "PictureOrClip")
    }
    const before = async (atMost: number) => (await files.usedBefore(["PictureOrClip"], atMost)).map(({ fileName }) => fileName)
    expect(await before(4)).toEqual(["a.png", "week.mkv", "b.png"])
    disk.delete("/videos/week.mkv")
    expect(await before(2)).toEqual(["a.png", "b.png"])
    // Added once more from somewhere else, it was still used.
    disk.set("/desktop/week.mkv", { changedAtMs: 2, holds: facts() })
    await files.add("/desktop/week.mkv", RECORDING)
    expect(await before(4)).toEqual(["a.png", "week.mkv", "b.png"])
  })

  test("may come without a place on the disk: a picture that can be read gets one, and anything else is refused", async () => {
    const files = open()
    const bytes = Uint8Array.from("p".repeat(64), letter => letter.charCodeAt(0))
    expect(await files.paste("image.png", bytes)).toEqual({ ok: true, value: { kind: "Picture", id: "id-1", fileName: "image.png", ...picture("p".repeat(64)) } })
    expect(await files.open("id-1")).toMatchObject({ path: "/pasted/image.png" })
    expect(await files.paste("damaged.png", new Uint8Array())).toEqual({ ok: false, problem: { code: "CantBeRead", fileName: "damaged.png" } })
    expect([...disk.keys()].filter(path => path.startsWith("/pasted"))).toEqual(["/pasted/image.png"])
    for (const fileName of ["song.mp3", "image"]) expect(await files.paste(fileName, bytes)).toEqual({ ok: false, problem: { code: "NotUsable", fileName } })
    expect(kept).toHaveLength(1)
  })
})

describe("a picture that was changed in another program and saved in its place", () => {
  const [first, second, third] = ["1".repeat(64), "2".repeat(64), "3".repeat(64)] as const
  const LOGO = "/art/logo.png"

  test("is told with an id of its own and its last use, twice after two changes, and no page is told that a file was added", async () => {
    disk.set(LOGO, { changedAtMs: 1, holds: picture(first) })
    const files = open()
    await files.add(LOGO, KINDS_FOR.PictureOrClip)
    await files.used("id-1", "PictureOrClip")
    changed.mockClear()

    disk.set(LOGO, { changedAtMs: 2, holds: picture(second) })
    const became = { kind: "Picture", id: "id-2", fileName: "logo.png", ...picture(second) }
    expect(await files.here([first])).toEqual({ [first]: { id: "id-1", isMissing: true, became } })
    expect(await files.here([first, second])).toEqual({ [first]: { id: "id-1", isMissing: true, became }, [second]: { id: "id-2", isMissing: false } })
    expect(await files.usedBefore(["PictureOrClip"], 4)).toEqual([became])

    disk.set(LOGO, { changedAtMs: 3, holds: picture(third) })
    const again = { ...became, id: "id-3", ...picture(third) }
    expect(await files.here([first, second])).toEqual({ [first]: { id: "id-1", isMissing: true, became: again }, [second]: { id: "id-2", isMissing: true, became: again } })
    expect(await files.usedBefore(["PictureOrClip"], 4)).toEqual([again])
    expect(changed).not.toHaveBeenCalled()
  })

  test("is only missing when no picture lies there, as a clip and a song are whatever lies there", async () => {
    disk = new Map([[LOGO, { changedAtMs: 1, holds: picture(first) }], ["/art/tour.mp4", { changedAtMs: 1, holds: facts() }], ["/art/song.mp3", { changedAtMs: 1, holds: song(second) }]])
    const files = open()
    for (const path of [...disk.keys()]) await files.add(path, KINDS_FOR.Anything)
    disk = new Map([[LOGO, { changedAtMs: 2, holds: "CantBeRead" }], ["/art/tour.mp4", { changedAtMs: 2, holds: facts(OTHER) }], ["/art/song.mp3", { changedAtMs: 2, holds: song(third) }]])
    expect(await files.here([first, FINGERPRINT, second])).toEqual({ [first]: { id: "id-1", isMissing: true }, [FINGERPRINT]: { id: "id-2", isMissing: true }, [second]: { id: "id-3", isMissing: true } })
    disk = new Map()
    expect(await files.here([first])).toEqual({ [first]: { id: "id-1", isMissing: true } })
    expect(kept).toHaveLength(3)
  })
})

describe("a file of a look", () => {
  const LOGO = { name: "logo.png", fingerprint: FINGERPRINT, bytes: 48_213 }
  const sent = async function* (fingerprint = FINGERPRINT) { yield await Promise.resolve(new TextEncoder().encode(fingerprint)) }
  const never = async function* (): AsyncGenerator<Uint8Array> { yield await Promise.reject(new Error("Nobody reads this")) }

  test("is a file like the others once it came, is answered at once when it is here, and is offered again only after somebody used it", async () => {
    const files = open()
    expect(await files.takeFromLook(LOGO, sent())).toEqual({ ok: true, value: { kind: "Picture", id: "id-1", fileName: "logo.png", ...picture(FINGERPRINT) } })
    expect(untrimmed, "making room failed, and the file is there").toHaveBeenCalledOnce()
    expect(await files.takeFromLook(LOGO, never())).toMatchObject({ ok: true, value: { id: "id-1" } })
    expect(await files.open("id-1")).toMatchObject({ path: "/looks/logo.png" })
    expect(await files.usedBefore(["PictureOrClip"], 4)).toEqual([])
    await files.used("id-1", "PictureOrClip")
    expect(await files.usedBefore(["PictureOrClip"], 4)).toMatchObject([{ id: "id-1" }])

    // The founder adds the same file: from then on it is theirs, wherever they keep it.
    disk.set("/brand/logo.png", { changedAtMs: 4, holds: picture(FINGERPRINT) })
    expect(await files.add("/brand/logo.png", KINDS_FOR.PictureOrClip)).toMatchObject({ ok: true, value: { id: "id-1" } })
    expect(await files.open("id-1")).toMatchObject({ path: "/brand/logo.png" })
  })

  test("comes again when it is gone or somebody changed it, and never becomes another picture", async () => {
    const files = open()
    await files.takeFromLook(LOGO, sent())
    disk.set("/looks/logo.png", { changedAtMs: 9, holds: picture(OTHER) })
    expect(await files.here([FINGERPRINT])).toEqual({ [FINGERPRINT]: { id: "id-1", isMissing: true } })
    expect(await files.takeFromLook(LOGO, sent())).toMatchObject({ ok: true, value: { id: "id-1" } })
    expect(await files.here([FINGERPRINT])).toEqual({ [FINGERPRINT]: { id: "id-1", isMissing: false } })
  })

  test("that is another one than was announced, came in part or has no room is refused, and nothing stays", async () => {
    const files = open()
    const refused = { ok: false, problem: { code: "CantBeRead", fileName: "logo.png" } }
    expect(await files.takeFromLook(LOGO, sent(OTHER))).toEqual(refused)
    expect(await files.takeFromLook(LOGO, (async function* () { /* The page went away before the first byte. */ })())).toEqual(refused)
    freeBytes = 48_000
    expect(await files.takeFromLook(LOGO, never())).toEqual({ ok: false, problem: { code: "NoRoom", missingBytes: 213 } })
    expect([kept, disk.has("/looks/logo.png")]).toEqual([[], false])
  })
})

describe("a recording that isn't where it was", () => {
  test("is missing until the same one is shown again, whatever it is called now", async () => {
    const files = open()
    await files.add("/videos/week.mkv", RECORDING)
    disk = new Map([["/archive/monday.mkv", { changedAtMs: 7, holds: facts() }], ["/archive/week.mkv", { changedAtMs: 7, holds: facts(OTHER, 130_000) }]])
    expect(await files.here([FINGERPRINT, OTHER])).toEqual({ [FINGERPRINT]: { id: "id-1", isMissing: true } })
    expect(await files.open("id-1")).toBeUndefined()

    // Another video under the same name isn't it.
    expect(await files.pointTo(FINGERPRINT, "/archive/week.mkv", RECORDING)).toEqual({ ok: false, problem: { code: "AnotherRecording", fileName: "week.mkv", lengthMs: 130_000 } })
    expect(await files.open("id-1")).toBeUndefined()

    expect(await files.pointTo(FINGERPRINT, "/archive/monday.mkv", RECORDING)).toMatchObject({ ok: true, value: { id: "id-1", fileName: "monday.mkv" } })
    expect(await files.here([FINGERPRINT])).toEqual({ [FINGERPRINT]: { id: "id-1", isMissing: false } })
    expect(await files.open("id-1")).toMatchObject({ path: "/archive/monday.mkv" })
  })

  test("another file in its place counts as missing, and one that was only touched doesn't", async () => {
    const files = open()
    await files.add("/videos/week.mkv", RECORDING)
    disk.set("/videos/week.mkv", { changedAtMs: 2, holds: facts() })
    expect(await files.here([FINGERPRINT])).toMatchObject({ [FINGERPRINT]: { isMissing: false } })
    expect(kept).toMatchObject([{ changedAtMs: 2 }])
    disk.set("/videos/week.mkv", { changedAtMs: 3, holds: facts(OTHER) })
    expect(await files.here([FINGERPRINT])).toMatchObject({ [FINGERPRINT]: { isMissing: true } })
  })
})
