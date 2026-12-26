import { execFile, spawn } from "node:child_process"
import { randomFillSync } from "node:crypto"
import { once } from "node:events"
import { mkdir, readFile, rm, stat, statfs, symlink, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { promisify } from "node:util"

import { expect, test } from "@playwright/test"
import { currentChannel } from "@workbench/packaging/channel"
import { currentLayout } from "@workbench/packaging/install"
import { VIDEO_TOOLS_PARTS_FILE, type VideoToolsParts } from "@workbench/contracts"

import { helper, openRoutines, turnOn } from "../e2e/routines.ts"
import { row } from "../e2e/workbench.ts"
import { Computer } from "../fixtures/computer.ts"
import { ReleaseHost } from "../fixtures/release-host.ts"
import { Startup } from "../fixtures/startup.ts"
import { Engine } from "../video/engine.ts"
import { inUse, notice, openProgram, type Opened } from "./opened.ts"

const PROGRAM = "/opt/Workbench Test/workbench-test"
/** A disk of its own that a test may fill. `docker run --tmpfs` makes it. */
const DISK = "/small"
const LARGEST_DISK = 2 * 1024 * 1024 * 1024
const NO_ROOM = "There isn’t enough free disk space for the update."
const shot = (name: string) => join(resolve("artifacts/screens"), `linux-full-disk-${name}.png`)

test.skip(process.platform !== "linux", "Runs in tests/native/linux/Dockerfile")

let computer: Computer
let startup: Startup
let host: ReleaseHost
const open: Opened[] = []

test.beforeEach(async () => {
  const { blocks, bsize } = await statfs(DISK)
  if (blocks * bsize > LARGEST_DISK) throw new Error(`${DISK} is too large to fill. Start the container with the command in testing.md`)
  computer = await Computer.create("member", DISK)
  startup = new Startup(computer)
  host = await ReleaseHost.start()
})
test.afterEach(async () => {
  await empty()
  for (const one of open.splice(0)) await one.leave()
  await startup.clear()
  await host.stop()
  await computer.dispose()
})

test("#37 a start on a full disk keeps the version and the helper that work", async () => {
  host.publish("0.2.0")
  const first = await openWorkbench()
  await turnOn(first.window)
  await expect(notice(first.window)).toContainText("0.2.0 is ready", { timeout: 120_000 })
  await first.leave()

  // The settings can't be copied, so nothing is tried and the old helper isn't even ended.
  const helpers = await startup.helpers()
  await fill()
  const waiting = await openWorkbench()
  await expect(notice(waiting.window)).toContainText("0.2.0 is ready", { timeout: 30_000 })
  expect(await startup.helpers()).toEqual(helpers)
  await waiting.leave()
  await empty()
  const updated = await openWorkbench()
  await inUse(versionsFolder(), "0.2.0")
  await updated.leave()

  // The second record also has a version that can't be tried now, and the third never heard that its trial went well.
  // None may bring back the installed one.
  for (const record of [{ schema: 1, active: "0.2.0" }, { schema: 1, active: "0.2.0", next: "0.3.0" }, { schema: 1, trial: "0.2.0" }]) {
    await writeFile(recordFile(), JSON.stringify(record))
    await fill()
    const full = await openWorkbench()
    await full.window.getByRole("button", { name: "Settings" }).click()
    await expect(row(full.window, "workbench")).toContainText("0.2.0Up to date", { timeout: 30_000 })
    await expect(row(full.window, "background-routines")).toContainText(/0\.2\.0.*Ready/)
    await full.window.screenshot({ path: shot("start") })
    expect(await startup.helperPrograms()).toEqual([currentLayout(currentChannel).program(join(versionsFolder(), "0.2.0"))])
    expect(JSON.parse(await readFile(recordFile(), "utf8"))).toEqual(record)
    await full.leave()
    await empty()
  }
})

test("#35 a full disk leaves the startup entry whole when the helper has to be started again", async () => {
  const first = await openWorkbench()
  await turnOn(first.window)
  await first.leave()
  const entries = await startup.entries()
  expect(entries).toEqual([expect.objectContaining({ command: expect.stringContaining(PROGRAM) })])
  await startup.signOut()
  // Workbench's own start frees a few blocks, which would be enough for an entry.
  const release = await keepFull()
  try {
    const full = await openWorkbench()
    await openRoutines(full.window)
    await expect(helper(full.window).getByRole("alert")).toContainText("Couldn’t start background routines.")
    expect(await startup.entries()).toEqual(entries)
    await full.leave()
  } finally {
    await release()
  }
  // The next sign-in still finds it.
  await startup.signIn()
  await expect.poll(() => startup.helpers()).toHaveLength(1)
})

test("#38 a disk without any room is named as the cause, on Retry and at the next start", async () => {
  const first = await openWorkbench()
  await first.window.getByRole("button", { name: "Set up later" }).click()
  await first.window.getByRole("button", { name: "Settings" }).click()
  await expect(row(first.window, "workbench")).toContainText("Not checked", { timeout: 30_000 })
  await fill()
  host.publish("0.2.0")
  await row(first.window, "workbench").getByRole("button", { name: "Retry" }).click()
  await expect(row(first.window, "workbench")).toContainText(NO_ROOM, { timeout: 30_000 })
  await first.window.screenshot({ path: shot("retry") })
  await first.leave()

  const second = await openWorkbench()
  await second.window.getByRole("button", { name: "Settings" }).click()
  await expect(row(second.window, "workbench")).toContainText(NO_ROOM, { timeout: 30_000 })
  expect(host.downloads).toBe(0)
  await empty()
  await notice(second.window).getByRole("button", { name: "Retry" }).click()
  await expect(notice(second.window)).toContainText("0.2.0 is ready", { timeout: 120_000 })
})

test("a disk that fills up while a video is made is told as that, and with room the same export gets whole", async () => {
  const folder = join(DISK, "export")
  await mkdir(folder)
  const engine = new Engine(await systemsTools(folder))
  const pictures = { width: 1280, height: 720, frameRate: 30 }
  const comesAs = { kind: "Pictures", bitsPerSecond: 60_000_000 } as const
  const [file, video] = [join(folder, "0.h264"), join(folder, "video.mp4")]
  // Noise, which no encoder makes small.
  async function* drawn(meanwhile: () => Promise<void>) {
    for (let picture = 0; picture < 90; picture += 1) {
      if (picture === 30) await meanwhile()
      yield randomFillSync(new Uint8Array(1280 * 720 * 1.5))
    }
  }
  const film = { video, subtitles: { srt: join(folder, "video.srt"), vtt: join(folder, "video.vtt") }, lengthMs: 3_000, frames: 90, frameRate: 30, sound: [], lines: [{ startMs: 0, endMs: 900, text: "Hi." }] }
  try {
    await expect(engine.stretch({ file, frames: 90, pictures, comesAs }, drawn(fill))).rejects.toThrow("FullDisk")
    await empty()
    const stretches = [await engine.stretch({ file, frames: 90, pictures, comesAs }, drawn(() => Promise.resolve()))]
    await fill()
    await expect(engine.film({ ...film, stretches })).rejects.toThrow("FullDisk")
    await empty()
    await engine.film({ ...film, stretches })
    expect((await stat(video)).size).toBeGreaterThan((await stat(file)).size)
  } finally {
    await engine.leave()
    await rm(folder, { recursive: true, force: true })
  }
})

/** A folder of video tools that holds the system's own programs. What isn't used here only has a name. */
async function systemsTools(folder: string): Promise<string> {
  for (const program of ["ffmpeg", "ffprobe"]) await symlink(`/usr/bin/${program}`, join(folder, program))
  const parts: VideoToolsParts = {
    ffmpeg: "ffmpeg", ffprobe: "ffprobe", whisper: "whisper", model: { file: "model", wordTimes: "model" }, voiceDetection: "voice", sample: { file: "sample.mp4", heard: "heard.json", levels: "levels" },
  }
  await writeFile(join(folder, VIDEO_TOOLS_PARTS_FILE), JSON.stringify(parts))
  return folder
}

/** Takes the last free byte. dd ends with an error once nothing more fits. */
async function fill(): Promise<void> {
  await promisify(execFile)("dd", ["if=/dev/zero", `of=${join(DISK, "filler")}`, "bs=64k"]).catch(() => undefined)
  expect((await statfs(DISK)).bavail).toBe(0)
}

/** Another program takes every byte that gets free, until the returned function ends it and makes room. */
async function keepFull(): Promise<() => Promise<void>> {
  await fill()
  const filler = spawn("sh", ["-c", `while :; do dd if=/dev/zero bs=4k >> ${join(DISK, "filler")} 2>/dev/null; done`], { detached: true, stdio: "ignore" })
  const ended = once(filler, "exit")
  return async () => {
    if (filler.pid !== undefined) process.kill(-filler.pid, "SIGKILL")
    await ended
    await empty()
  }
}

async function empty(): Promise<void> {
  await rm(join(DISK, "filler"), { force: true })
}

function versionsFolder(): string {
  return join(computer.home, ".local", "share", "workbench-test", "versions")
}

function recordFile(): string {
  return join(versionsFolder(), "bundles.json")
}

async function openWorkbench(): Promise<Opened> {
  const opened = await openProgram(PROGRAM, [`--user-data-dir=${computer.data}`, ...host.switches], computer.env)
  open.push(opened)
  return opened
}
