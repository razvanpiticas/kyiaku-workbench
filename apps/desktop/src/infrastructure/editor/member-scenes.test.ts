import { createHash } from "node:crypto"
import { mkdtemp, readFile, readdir, rm, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { PRODUCTS } from "@workbench/products"
import { beforeEach, expect, test, vi } from "vitest"

import type { SignedInSite } from "../views/realm-memberships.ts"
import { MemberScenes } from "./member-scenes.ts"
import { SceneCodeStore } from "./scene-code-store.ts"

const PROJECT = "0199f0d0-0000-7000-8000-000000000022"
const ANOTHER = "0199f0d0-0000-7000-8000-000000000023"
const RUN = "0199f0d0-0000-7000-8000-000000000033"
const TEXT = "\ufeff<svg>Desenul meu</svg>\n"
const SHA = createHash("sha256").update(TEXT).digest("hex")
const signal = new AbortController().signal
const run = { projectId: PROJECT, runId: RUN, signal }
const request = vi.fn<(url: string, init: RequestInit) => Promise<Response>>()
vi.mock("electron", () => ({ session: { fromPartition: () => ({ fetch: request }) } }))

function setup() {
  const product = PRODUCTS.find(product => product.videos)
  if (!product) throw new Error("Missing editor")
  const access = {
    account: { id: "one" }, refused: vi.fn(),
    pass: vi.fn(() => Promise.resolve({ accessToken: "member", account: { id: "one" } })),
  }
  return { access, studio: new MemberScenes({ product, access: access as unknown as SignedInSite["access"] }) }
}

beforeEach(() => request.mockReset())

test("each request has a new limit and is signed as the same member, the agent signs the text and the folder", async () => {
  const { studio } = setup()
  request.mockResolvedValueOnce(Response.json([SHA]))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json({ filmVersion: 4, files: [] }))
  expect(await studio.missing(run, [SHA])).toEqual([SHA])
  const code = { sha256: SHA, bytes: Buffer.byteLength(TEXT) }
  await studio.send(run, { ...code, text: TEXT })
  await studio.put(run, [{ path: "art.svg", code }], ["old.js"])
  const sent = request.mock.calls.map(([url, init]) => {
    const headers = new Headers(init.headers)
    expect(headers.get("authorization")).toBe("Bearer member")
    expect(headers.get("X-Benevox-Run-Id")).toBe(RUN)
    expect(init.redirect).toBe("error")
    expect(init.credentials).toBe("omit")
    return [init.method, new URL(url).pathname.split(PROJECT + "/")[1], headers.get("content-type"), init.body]
  })
  expect(sent).toEqual([
    ["POST", "code/missing", "application/json", JSON.stringify({ sha256: [SHA] })],
    ["PUT", "code/" + SHA, "text/plain; charset=utf-8", TEXT],
    ["POST", "folder", "application/json", JSON.stringify({ put: [{ path: "art.svg", code }], gone: ["old.js"] })],
  ])
  expect(new Set(request.mock.calls.map(([, options]) => options.signal)).size).toBe(3)
})

test("the progress of a voice comes from its own automatic transcript", async () => {
  const { studio } = setup()
  const fileId = "0199f0d0-0000-7000-8000-000000000044"
  const id = "0199f0d0-0000-7000-8000-000000000055"
  const live = { id, fileId, askedLanguage: "auto", track: 0, heardLanguage: "en", partCount: 2, isComplete: false }
  request.mockResolvedValueOnce(Response.json([])).mockResolvedValueOnce(Response.json({ filmVersion: 4, files: [] })).mockResolvedValueOnce(Response.json({
    filmVersion: 5,
    transcripts: [live, { ...live, askedLanguage: "fr" }, { ...live, track: 1 }, { ...live, fileId: null }],
  }))
  await studio.missing(run, [])
  await studio.put(run, [], ["gone.js"])
  expect(await studio.voices(run, signal)).toEqual([{ fileId, transcriptId: id, heardLanguage: "en", partCount: 2, isComplete: false }])
  expect(request.mock.calls.at(-1)?.[0]).toMatch(/\/live\?afterFilmVersion=4$/)
})

test("the agent hears which name Studio refused in the folder", async () => {
  const { studio } = setup()
  const reason = "This project has no file “intro.js”."
  request.mockResolvedValueOnce(Response.json([])).mockResolvedValueOnce(Response.json({ errors: { gone: [reason] } }, { status: 400 }))
  await studio.missing(run, [])
  await expect(studio.put(run, [], ["intro.js"])).rejects.toThrow(reason)
})

test("an older product and a changed account both stop the upload", async () => {
  const { studio, access } = setup()
  request.mockResolvedValueOnce(new Response(null, { status: 404 })).mockResolvedValueOnce(Response.json([SHA]))
  await expect(studio.missing(run, [SHA])).rejects.toThrow("Benevox doesn't know scenes yet.")
  await studio.missing(run, [SHA])
  access.pass.mockResolvedValueOnce({ account: { id: "two" }, accessToken: "other" })
  await expect(studio.put(run, [], ["old.js"])).rejects.toThrow(/Sign in/)
  expect(request).toHaveBeenCalledTimes(2)
})

test("a cache hit needs the right member, project and digest, and its 90 days begin anew", async () => {
  const folder = await mkdtemp(join(tmpdir(), "workbench-code-"))
  try {
    const source = { account: "one", load: vi.fn((): Promise<Uint8Array | undefined> => Promise.resolve(Buffer.from(TEXT))) }
    const code = new SceneCodeStore(folder, source)
    const path = await code.read(PROJECT, SHA, signal)
    if (!path) throw new Error("No code")
    expect(await readFile(path, "utf8")).toEqual(TEXT)
    await utimes(path, 1, 1)
    expect(await code.read(PROJECT, SHA, signal)).toEqual(path)
    await code.trim()
    expect(source.load).toHaveBeenCalledOnce()
    await writeFile(path, "wrong")
    expect(await code.read(PROJECT, SHA, signal)).toEqual(path)
    expect(await readFile(path, "utf8")).toEqual(TEXT)
    source.load.mockResolvedValueOnce(undefined)
    expect(await code.read(ANOTHER, SHA, signal)).toBeUndefined()
    source.account = "two"
    source.load.mockResolvedValueOnce(Buffer.from("other"))
    await expect(code.read(PROJECT, SHA, signal)).rejects.toThrow(/other code/)
    await utimes(path, 1, 1)
    await code.trim()
    expect(await readdir(join(folder, "scene-code"))).toEqual([])
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})
