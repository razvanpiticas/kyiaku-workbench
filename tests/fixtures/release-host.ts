import { execFile } from "node:child_process"
import { createHash, generateKeyPairSync, X509Certificate } from "node:crypto"
import { once } from "node:events"
import { createReadStream } from "node:fs"
import { mkdtemp, readFile, rm, stat } from "node:fs/promises"
import type { ServerResponse } from "node:http"
import { createServer, type Server } from "node:https"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { pipeline } from "node:stream/promises"
import { setTimeout as delay } from "node:timers/promises"
import { promisify } from "node:util"

import { releaseSchema } from "@workbench/contracts"
import { PRODUCTS } from "@workbench/products"

import { signRelease } from "../../packaging/release.ts"
import { currentChannel } from "../../packaging/channel.ts"
import { findOpenssl, loadSigning } from "../../packaging/signing.ts"

const ARTIFACTS = join(import.meta.dirname, "..", "..", "artifacts")
const UPDATES = join(ARTIFACTS, "updates")
/** More than any disk has. */
const HUGE = 2 ** 52
/** Names an account, and nothing here checks its signature. */
const TOKEN = `header.${Buffer.from(JSON.stringify({ sub: "member" })).toString("base64url")}.signature`
const MANIFEST = `workbench-test-${process.platform}-${process.arch}.json`

/** What is wrong with the release this computer receives. */
type Fault =
  /** The connection ends in the middle of the download. */
  | "cut"
  /** The download never ends by itself. */
  | "slow"
  /** One byte of the download differs. */
  | "changed"
  /** The manifest is signed with another key. */
  | "foreign"
  /** The release needs more space than any disk has. */
  | "huge"

/**
 * The test channel's release host, and every product site, on this computer only. Chromium's own switches send the
 * app here and accept this one certificate, so the app needs no test switch and no certificate store changes.
 */
export class ReleaseHost {
  readonly #server: Server
  readonly #certificate: string
  readonly #folder: string
  #release: { readonly version: string, readonly fault?: Fault | undefined } | undefined
  /** How many downloads were started. */
  downloads = 0
  /** How long the list of releases takes to answer. */
  delayMs = 0

  private constructor(server: Server, certificate: string, folder: string) {
    this.#server = server
    this.#certificate = certificate
    this.#folder = folder
  }

  static async start(): Promise<ReleaseHost> {
    const folder = await mkdtemp(join(tmpdir(), "workbench-host-"))
    const [key, certificate] = [join(folder, "key.pem"), join(folder, "certificate.pem")]
    // Git's shell rewrites arguments that start with a slash.
    await promisify(execFile)(findOpenssl(), [
      "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=release.test", "-keyout", key, "-out", certificate,
    ], { env: { ...process.env, MSYS_NO_PATHCONV: "1" } })
    const text = await readFile(certificate, "utf8")
    const server = createServer({ key: await readFile(key), cert: text })
    const host = new ReleaseHost(server, text, folder)
    server.on("request", (request, response) => {
      host.#answer(new URL(request.url ?? "/", `https://${request.headers.host ?? "unknown.test"}`), request.headers.cookie, response).catch(() => response.destroy())
    })
    server.listen(0, "127.0.0.1")
    await once(server, "listening")
    return host
  }

  /** Arguments that bring every address the app asks for to this host. */
  get switches(): string[] {
    const { port } = this.#server.address() as AddressInfo
    const key = createHash("sha256").update(new X509Certificate(this.#certificate).publicKey.export({ type: "spki", format: "der" })).digest("base64")
    return [`--host-resolver-rules=MAP * 127.0.0.1:${port}`, `--ignore-certificate-errors-spki-list=${key}`]
  }

  publish(version: string, fault?: Fault): void {
    this.#release = { version, fault }
  }

  async stop(): Promise<void> {
    this.#server.closeAllConnections()
    this.#server.close()
    await rm(this.#folder, { recursive: true, force: true })
  }

  async #answer(address: URL, cookie: string | undefined, response: ServerResponse): Promise<void> {
    if (address.hostname !== "release.test") return product(address.href, cookie, response)
    if (!this.#release) return void response.writeHead(404).end()
    const { version, fault } = this.#release
    const name = basename(address.pathname)
    if (name === MANIFEST) {
      await delay(this.delayMs)
      return void response.end(await this.#manifest(version, fault))
    }
    await this.#download(join(UPDATES, version, name), fault, response)
  }

  async #manifest(version: string, fault: Fault | undefined): Promise<string> {
    const text = await readFile(join(UPDATES, version, MANIFEST), "utf8")
    if (fault !== "foreign" && fault !== "huge") return text
    const { os, arch, url, unpacked } = releaseSchema.parse(JSON.parse(text))
    const artifact = { file: join(UPDATES, version, basename(url)), version, os, arch, url }
    const release = fault === "foreign"
      ? await signRelease({ ...artifact, unpacked }, generateKeyPairSync("ed25519").privateKey)
      : await signRelease({ ...artifact, unpacked: HUGE }, (await loadSigning(currentChannel, join(ARTIFACTS, "signing"))).releaseKey)
    return JSON.stringify(release)
  }

  async #download(file: string, fault: Fault | undefined, response: ServerResponse): Promise<void> {
    this.downloads += 1
    const { size } = await stat(file)
    response.writeHead(200, { "content-length": size })
    await pipeline(contents(file, size, fault), response)
  }
}

async function* contents(file: string, size: number, fault: Fault | undefined): AsyncGenerator<Buffer> {
  let sent = 0
  for await (const chunk of createReadStream(file, { highWaterMark: 1024 * 1024 })) {
    const bytes = chunk as Buffer
    if (fault === "changed" && sent === 0) bytes[500_000] = (bytes[500_000] ?? 0) ^ 1
    if (fault === "cut" && sent > size / 3) throw new Error("The connection is cut")
    if (fault === "slow") await delay(500)
    yield bytes
    sent += bytes.length
  }
}

/** A product site that remembers its member with a cookie, and confirms every membership. */
function product(address: string, cookie: string | undefined, response: ServerResponse): void {
  const known = cookie?.includes("session=member") ?? false
  if (PRODUCTS.some(({ session }) => session === address)) return json(response, known ? { user: {}, accessToken: TOKEN } : null)
  if (PRODUCTS.some(({ membership }) => membership === address)) return json(response, { hasTenant: true })
  response.writeHead(200, { "content-type": "text/html", ...(!known && { "set-cookie": "session=member; Max-Age=86400; Secure; HttpOnly; Path=/" }) })
  response.end(`<title>Product</title><h1>${known ? "Welcome back" : "Signed in"}</h1>`)
}

function json(response: ServerResponse, value: unknown): void {
  response.writeHead(200, { "content-type": "application/json" })
  response.end(JSON.stringify(value))
}
