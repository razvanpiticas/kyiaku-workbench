import { generateKeyPairSync, type KeyObject } from "node:crypto"
import { once } from "node:events"
import { createReadStream, existsSync } from "node:fs"
import { link, mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises"
import { createServer, type Server, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"

import { PERSON_TOOLS_FILE, RELEASE_TRUST_FILE, VIDEO_TOOLS_FILE, type BuiltPersonDownload, type BuiltVideoTools, type ReleaseTrust } from "@workbench/contracts"
import { fileDigest } from "@workbench/programs"

import { folderSize } from "../../packaging/folder-size.ts"
import { PERSON_OUTPUT, readBuiltPersonTools } from "../../packaging/person-tools/built.ts"
import { signPersonTools } from "../../packaging/person-tools/list.ts"
import { makeArchive } from "../../packaging/video-tools/archive.ts"
import { readBuiltVideoTools, TOOLS } from "../../packaging/video-tools/built.ts"
import { signVideoTools } from "../../packaging/video-tools/list.ts"

/** Makes a program from the source offer the tools of a host. */
export const VIDEO_TOOLS_HOOK = join(import.meta.dirname, "video-tools.mjs")

/** The same, and answers the computer's window for choosing a file. */
export const INSTALLED_VIDEO_TOOLS_HOOK = join(import.meta.dirname, "installed-video-tools.mjs")

/** Serves the video tools on this computer, with a list signed by a key of its own. */
export class VideoToolsHost {
  readonly #server: Server
  readonly #file: string
  readonly #built: BuiltVideoTools
  readonly #key: KeyObject
  readonly #trust: ReleaseTrust
  readonly #made: string | undefined
  #person: BuiltPersonDownload | undefined
  /** Sends only this many bytes of the archive, and keeps the line open until `go`. */
  #held: { readonly bytes: number, readonly done: PromiseWithResolvers<undefined> } | undefined

  private constructor(server: Server, file: string, built: BuiltVideoTools, made: string | undefined) {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519")
    this.#server = server
    this.#file = file
    this.#built = built
    this.#key = privateKey
    this.#trust = { downloads: "https://release.test", key: publicKey.export({ type: "spki", format: "pem" }).toString() }
    this.#made = made
  }

  /** Serves an archive that a build made. */
  static async start(file: string, built: BuiltVideoTools, made?: string): Promise<VideoToolsHost> {
    const server = createServer()
    const host = new VideoToolsHost(server, file, built, made)
    server.on("request", (request, response) => { host.#answer(request.url, response).catch(() => response.destroy()) })
    server.listen(0, "127.0.0.1")
    await once(server, "listening")
    return host
  }

  /** Serves small tools that do nothing, for tests of everything around them. */
  static async small(): Promise<VideoToolsHost> {
    const folder = await mkdtemp(join(tmpdir(), "workbench-video-tools-"))
    const content = join(folder, "video-tools")
    await mkdir(content)
    await writeFile(join(content, "parts.json"), "{}")
    // Random letters, so that the archive isn't much smaller.
    await writeFile(join(content, "model.bin"), Array.from({ length: 200_000 }, () => Math.random().toString(36).slice(2)).join(""))
    const file = await makeArchive(content, join(folder, "archive"))
    const { platform: os, arch } = process
    if ((os !== "win32" && os !== "linux") || (arch !== "x64" && arch !== "arm64")) throw new Error(`There are no video tools for ${os}-${arch}`)
    return VideoToolsHost.start(file, {
      kind: "video-tools", version: "1.0.0", os, arch, url: "https://release.test/video-tools",
      digest: await fileDigest(file), size: (await stat(file)).size, unpacked: await folderSize(content),
    }, folder)
  }

  /** Puts the tools that `pnpm video-tools` made here into a member's data folder, as if they had been downloaded. Nothing without such a build. */
  static async installed(data: string): Promise<VideoToolsHost | undefined> {
    const { platform: os, arch } = process
    if ((os !== "win32" && os !== "linux") || (arch !== "x64" && arch !== "arm64")) return undefined
    const built = await readBuiltVideoTools(os, arch)
    // The Linux container has only a list of them, for its packages.
    if (!built || !existsSync(TOOLS)) return undefined
    const folder = join(data, "video", "tools", built.version)
    for (const entry of await readdir(TOOLS, { withFileTypes: true, recursive: true })) {
      if (!entry.isFile()) continue
      const from = join(entry.parentPath, entry.name)
      const to = join(folder, from.slice(TOOLS.length))
      await mkdir(dirname(to), { recursive: true })
      // A second name for the same file: nothing of a gigabyte is copied.
      await link(from, to)
    }
    return VideoToolsHost.start(join(TOOLS, "parts.json"), built)
  }

  /** What Workbench's own start needs beside the hook. */
  get env(): Readonly<Record<string, string>> {
    const { port } = this.#server.address() as AddressInfo
    return { WORKBENCH_OFFERED_VIDEO_TOOLS: JSON.stringify({
      server: `http://127.0.0.1:${port}/`,
      files: {
        [VIDEO_TOOLS_FILE]: signVideoTools(this.#built, this.#key), [RELEASE_TRUST_FILE]: this.#trust,
        // A list left by packaging belongs to a different signing key. An absent offer hides that list too.
        [PERSON_TOOLS_FILE]: this.#person ? signPersonTools(this.#person, this.#key) : null,
      },
    }) }
  }

  /** Offer only files built on this computer. The regular tests need no models or network. */
  async offerPeople(): Promise<this> {
    this.#person = await readBuiltPersonTools(this.#built.os, this.#built.arch)
    return this
  }

  /** Stops every download in the middle, until the returned function runs. */
  hold(): () => void {
    const done = Promise.withResolvers<undefined>()
    this.#held = { bytes: Math.floor(this.#built.size / 2), done }
    return () => {
      this.#held = undefined
      done.resolve(undefined)
    }
  }

  async stop(): Promise<void> {
    this.#server.closeAllConnections()
    this.#server.close()
    if (this.#made !== undefined) await rm(this.#made, { recursive: true, force: true })
  }

  async #answer(path: string | undefined, response: ServerResponse): Promise<void> {
    const person = this.#person && Object.values(this.#person).find(part => path === "/" + basename(part.url))
    const file = person ? join(PERSON_OUTPUT, basename(person.url)) : this.#file
    response.writeHead(200, { "content-length": person?.size ?? this.#built.size })
    let sent = 0
    for await (const chunk of createReadStream(file)) {
      const bytes = chunk as Buffer
      if (this.#held && sent + bytes.length > this.#held.bytes) await this.#held.done.promise
      sent += bytes.length
      if (!response.write(bytes)) await once(response, "drain")
    }
    response.end()
  }
}
