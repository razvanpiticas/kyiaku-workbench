import { copyFile, readFile, stat, truncate, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { fingerprintOf } from "@workbench/video-engine/fingerprint"

import { expect, test } from "./engine.ts"
import { CAMERA } from "./make-recordings.ts"

const SONGS = ["song.mp3", "song.wav", "song.m4a", "song-lossless.m4a", "song.ogg", "song.flac"] as const
const SONG_MS = 60_000
/** What a packet at the end adds in some of the kinds. */
const SAME_LENGTH_MS = 30
const KEPT_SHARE = 0.6
/** How long the camera pair shows each of its pictures. */
const PICTURE_MS = 1000 / 30

test("music of every kind is read as long as it is heard, also when a file claims more than it holds", async ({ filmFiles, engine, folder }) => {
  for (const name of SONGS) {
    const path = filmFiles[name]
    const facts = await engine.do("readSound", { path })
    expect({ name, ...facts }).toMatchObject({ name, fingerprint: await fingerprintOf(path), sizeBytes: (await stat(path)).size, soundTracks: [{ index: 0, name: null }] })
    expect(Math.abs(facts.lengthMs - SONG_MS), `the length of ${name}`).toBeLessThanOrEqual(SAME_LENGTH_MS)
  }
  const cutOff = join(folder, "cut-off.mp3")
  await copyFile(filmFiles["song.mp3"], cutOff)
  await truncate(cutOff, Math.round((await stat(cutOff)).size * KEPT_SHARE))
  expect((await engine.do("readSound", { path: cutOff })).lengthMs).toBeLessThan(SONG_MS * 0.7)
})

test("a picture is read whole or refused, whatever its name looks like", async ({ filmFiles, engine, folder }) => {
  // ffmpeg would look for a row of pictures under such a name.
  const patterned = join(folder, "50%d {1}.jpg")
  await copyFile(filmFiles["turned.jpg"], patterned)
  // Browsers save what they show under the ending that the address had.
  const misnamed = join(folder, "logo.jpg")
  await copyFile(filmFiles["picture.webp"], misnamed)
  // Some programs write more behind the end of a PNG.
  const longer = join(folder, "longer.png")
  await writeFile(longer, Buffer.concat([await readFile(filmFiles["see-through.png"]), Buffer.from("written behind the picture's end")]))
  for (const path of [filmFiles["see-through.png"], filmFiles["large.jpg"], filmFiles["turned.jpg"], filmFiles["picture.webp"], patterned, misnamed, longer]) {
    expect(await engine.do("readPicture", { path })).toEqual({ fingerprint: await fingerprintOf(path), sizeBytes: (await stat(path)).size })
  }
  const list = join(folder, "list.png")
  await writeFile(list, `#EXTM3U\n#EXTINF:12,\n${filmFiles["song.mp3"]}\n#EXT-X-ENDLIST\n`)
  const sound = join(folder, "song.png")
  await writeFile(sound, await readFile(filmFiles["song.wav"]))
  for (const path of [filmFiles["cut-off.png"], filmFiles["cut-off.jpg"], filmFiles["cut-off.webp"], list, sound]) {
    await expect(engine.do("readPicture", { path }), path).rejects.toThrow("CantBeRead")
  }
  // Neither does a list or a picture pass for a song.
  for (const path of [list, filmFiles["large.jpg"]]) await expect(engine.do("readSound", { path }), path).rejects.toThrow("CantBeRead")
})

test("a camera's file shows the same picture as a recording of half an hour at its start, in its middle and at its end", async ({ cameraPair, engine }) => {
  const found = await engine.do("lineUp", { recording: { path: cameraPair["long-screen.mp4"], tracks: [0] }, camera: { path: cameraPair["long-camera.mp4"], track: 0 } })
  if (!found.isLinedUp) throw new Error("Not lined up")
  for (const atS of [10, 930, 1_850]) {
    const [seen, right] = [(atS * 1000 - found.startsLaterMs) * (1 + found.clockPpm / 1_000_000), (atS + CAMERA.startsEarlierS) * 1000 * (1 + CAMERA.clockPpm / 1_000_000)]
    expect(Math.abs(seen - right), `at ${atS} s`).toBeLessThan(PICTURE_MS)
  }
})
