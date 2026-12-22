import { createHmac, randomBytes } from "node:crypto"
import { mkdir, readFile, rm, stat } from "node:fs/promises"
import { join } from "node:path"

import { enrolmentSchema, type Enrolment } from "@workbench/contracts"

import { takeLock } from "./lock.ts"
import { writeWhole } from "./whole-file.ts"

/** The longest socket path macOS accepts. Linux allows four more. */
const MAX_SOCKET_PATH = 103

/** What the helper and the desktop share on disk. The folder exists only while the member wants the helper. */
export class HelperFolder {
  readonly checkInFile: string
  readonly lockFile: string
  readonly wakeFile: string
  readonly #folder: string
  readonly #enrolmentFile: string

  /** Takes the folder that holds Workbench's own settings. */
  constructor(data: string) {
    this.#folder = join(data, "helper")
    this.#enrolmentFile = join(this.#folder, "enrolment.json")
    this.checkInFile = join(this.#folder, "check-in")
    this.lockFile = join(this.#folder, "lock")
    this.wakeFile = join(this.#folder, "wake.json")
  }

  /** A damaged one holds no secret that anybody could prove, so it counts as none, and the next consent writes another. */
  async enrolment(): Promise<Enrolment | undefined> {
    const text = await unlessMissing(readFile(this.#enrolmentFile, "utf8"))
    return text === undefined ? undefined : parse(text)
  }

  /** Only this member can read the folder: by its mode here, by the profile's own access list on Windows. */
  async enrol(deviceId: string): Promise<void> {
    const enrolment: Enrolment = { deviceId, secret: randomBytes(32).toString("hex") }
    await mkdir(this.#folder, { recursive: true, mode: 0o700 })
    await writeWhole(this.#enrolmentFile, JSON.stringify(enrolment))
  }

  async lastCheckIn(): Promise<Date | undefined> {
    return (await unlessMissing(stat(this.checkInFile)))?.mtime
  }

  /** True while a helper process runs, even one that doesn't answer yet. */
  async isHeld(): Promise<boolean> {
    if (await unlessMissing(stat(this.#folder)) === undefined) return false
    const lock = takeLock(this.lockFile)
    lock?.release()
    return lock === undefined
  }

  /**
   * Removes the folder, or returns false while a helper process holds the lock. Holding the lock itself keeps a
   * helper that is only starting from taking over an enrolment that is about to go.
   */
  async forget(): Promise<boolean> {
    if (await unlessMissing(stat(this.#folder)) === undefined) return true
    const lock = takeLock(this.lockFile)
    if (!lock) return false
    try {
      await rm(this.#enrolmentFile, { force: true })
    } finally {
      lock.release()
    }
    await rm(this.#folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    return true
  }

  /** Where the helper listens. On Windows only someone who knows the secret can work the name out. */
  address({ secret }: Enrolment): string {
    if (process.platform === "win32") {
      return `\\\\.\\pipe\\workbench-helper-${createHmac("sha256", Buffer.from(secret, "hex")).update("address").digest("hex")}`
    }
    const path = join(this.#folder, "control.sock")
    if (Buffer.byteLength(path) > MAX_SOCKET_PATH) throw new Error("The path of Workbench's data folder is too long for the helper")
    return path
  }
}

function parse(text: string): Enrolment | undefined {
  try {
    return enrolmentSchema.parse(JSON.parse(text))
  } catch {
    return undefined
  }
}

async function unlessMissing<T>(reading: Promise<T>): Promise<T | undefined> {
  try {
    return await reading
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined
    throw error
  }
}
