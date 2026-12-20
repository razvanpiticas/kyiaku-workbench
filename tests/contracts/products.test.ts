import { createServer } from "node:http"
import type { AddressInfo } from "node:net"

import { ConnectionLost, Forbidden, PRODUCTS, readToken, ServerError, SignInRefused, ToolServer } from "@workbench/products"
import { expect, test, vi } from "vitest"

import { MEMBER, ProductRealm, tokenOf } from "../fixtures/product-realm.ts"

const IDS = PRODUCTS.map(({ id }) => id)
const signal = AbortSignal.timeout(60_000)

function open(id: string, options: Partial<ConstructorParameters<typeof ToolServer>[0]> = {}) {
  const fake = new ProductRealm(id)
  const refused = vi.fn()
  const server = new ToolServer({
    endpoint: fake.product.toolServer, version: "1", fetch: fake.fetch, token: () => Promise.resolve(tokenOf(MEMBER)), refused, ...options,
  })
  return { fake, refused, server, reads: fake.product.reads, call: server.caller(signal) }
}

test.each(IDS)("%s: an agent gets every tool that the product offers, in its own words", async id => {
  const { fake, server } = open(id)
  const { instructions, capabilities, tools } = await server.catalogue(signal)
  expect(instructions).toBe(`The own words of ${fake.product.label}.`)
  expect(capabilities).toHaveProperty("resources")
  expect(tools.map(({ name }) => name)).toEqual(expect.arrayContaining(["server_info", "purge", "get_access_token", fake.change]))
  expect(tools.find(({ name }) => name === "server_info")).toEqual({
    name: "server_info", description: "server_info does what it says.", annotations: { readOnlyHint: true, destructiveHint: false }, inputSchema: { type: "object" },
  })
  expect(fake.calls.every(({ account }) => account === MEMBER.id)).toBe(true)
  expect(fake.calls.flatMap(({ tool }) => tool ?? [])).toEqual([])
})

test.each(IDS)("%s: an answer and a refusal come back exactly as the product gave them", async id => {
  const { server } = open(id)
  const use = (name: string, request: object) => server.request("tools/call", { name, arguments: { request } }, signal)
  expect(await use("get_insight", {})).toEqual({
    content: [{ type: "text", text: "{\"records\":[\"A record of another project\"]}" }], structuredContent: { records: ["A record of another project"] }, isError: false,
  })
  expect(await use("list_work_items", { projectId: "NONE", projectKey: "NONE" })).toMatchObject({ isError: true, structuredContent: { code: "CONFLICT" } })
  expect(await server.request("resources/read", { uri: "product://glossary" }, signal)).toMatchObject({ contents: [{ text: "One meaning each." }] })
  await expect(server.request("prompts/list", {}, signal)).rejects.toMatchObject({ code: -32601, message: "Method not found" })
  await expect(server.request("prompts/list", {}, signal)).rejects.toThrow(ServerError)
})

test.each(["noOrganisation", "forbidden"] as const)("an account that the product doesn't let in is told apart: %s", async agent => {
  const { fake, call } = open("fuseki")
  fake.agent = agent
  await expect(call("list_projects")).rejects.toThrow(Forbidden)
})

test("a token that isn't accepted is replaced once, and nothing runs in between", async () => {
  const tokens = [tokenOf(MEMBER, -10), tokenOf(MEMBER)]
  const token = () => Promise.resolve(tokens.shift() ?? "")
  const { fake, refused, call } = open("fuseki", { token })
  const old = tokens[0]
  expect(await call("list_projects")).toEqual({ result: [] })
  expect(refused).toHaveBeenCalledExactlyOnceWith(old)
  expect(fake.calls.filter(({ tool }) => tool === "list_projects")).toHaveLength(1)
  await expect(call("list_projects")).rejects.toThrow(SignInRefused)
})

test("a request whose token can't be had isn't sent", async () => {
  const { fake, call } = open("fuseki", { token: () => Promise.reject(new Error("another account")) })
  await expect(call("create_work_item", { request: { projectKey: "KWB" } })).rejects.toThrow("another account")
  expect(fake.calls).toEqual([])
})

/** A server whose answers a test writes byte by byte. */
async function streaming(answer: (write: (text: string) => void, id: number) => Promise<void> | void, type = "text/event-stream") {
  const http = createServer((request, response) => {
    let body = ""
    request.on("data", (data: Buffer) => { body += data.toString() })
    request.on("end", () => {
      const { id } = JSON.parse(body) as { id: number }
      response.writeHead(200, { "content-type": type })
      void Promise.resolve(answer(text => void response.write(text), id)).then(() => response.end())
    })
  })
  await new Promise<void>(resolve => http.listen(0, "127.0.0.1", resolve))
  const { server } = open("fuseki", { endpoint: `http://127.0.0.1:${(http.address() as AddressInfo).port}/`, fetch: globalThis.fetch })
  return { server, close: () => http.close() }
}
const pause = () => new Promise(resolve => setTimeout(resolve, 20))

test("an answer is read out of a stream in pieces, past other messages and without waiting for the end", async () => {
  const held = Promise.withResolvers<undefined>()
  const { server, close } = await streaming(async (write, id) => {
    write("event: message\r\ndata: {\"jsonrpc\":\"2.0\",\"method\":\"notifications/progress\",\"params\":{}}\r\n\r\n: still there\n\n")
    const text = `data: ${JSON.stringify({ jsonrpc: "2.0", id, result: { name: "Ștefan" } })}\n\n`
    const bytes = Buffer.from(text)
    write(bytes.subarray(0, 30).toString())
    await pause()
    write(bytes.subarray(30).toString())
    await held.promise
  })
  expect(await server.request("tools/call", {}, signal)).toEqual({ name: "Ștefan" })
  held.resolve(undefined)
  close()
})

test.each([
  ["ends", (write: (text: string) => void) => write("data: {\"json")],
  ["is empty", () => undefined],
  ["answers somebody else", (write: (text: string) => void, id: number) => write(`data: ${JSON.stringify({ id: id + 1, result: {} })}\n\n`)],
] as const)("a stream that %s without the answer is a lost connection at once", async (_how, answer) => {
  const { server, close } = await streaming(answer)
  await expect(server.request("tools/call", {}, signal)).rejects.toThrow(ConnectionLost)
  close()
})

test("a server that fails or can't be reached is a lost connection, and giving up is not", async () => {
  const { fake, call } = open("fuseki")
  fake.lost = "list_work_items"
  await expect(call("list_work_items", { request: { projectKey: "KWB" } })).rejects.toThrow(ConnectionLost)
  await expect(open("fuseki", { fetch: () => Promise.reject(new TypeError("offline")) }).call("list_projects")).rejects.toThrow(ConnectionLost)
  const leaving = new AbortController()
  const { server, close } = await streaming(() => new Promise(resolve => { setTimeout(resolve, 200) }))
  const waiting = server.request("tools/call", {}, leaving.signal)
  leaving.abort(new Error("left"))
  await expect(waiting).rejects.not.toThrow(ConnectionLost)
  close()
})

test("a token names its account and its end, and one that can't be read is refused", () => {
  const issued = Date.parse("2026-12-20T12:00:00Z")
  expect(readToken(tokenOf(MEMBER, 300, issued))).toEqual({ account: MEMBER, endsAt: issued + 300_000 })
  for (const token of ["", "opaque", "header.%%%.signature", `header.${btoa("{}")}.signature`]) expect(() => readToken(token)).toThrow()
})

const NIGHTLY = { name: "Nightly", schedule: "0 2 * * *", timeZone: "Europe/Bucharest", isEnabled: true }
const WITH_ROUTINES = PRODUCTS.filter(({ reads }) => reads.routines).map(({ id }) => id)

test("Mentat and Fuseki have routines that Workbench shows", () => {
  expect(WITH_ROUTINES).toEqual(["mentat", "fuseki"])
})

test.each(WITH_ROUTINES)("%s: routines come from every project, in order and with reads alone", async id => {
  const { fake, reads, call } = open(id)
  expect(await reads.routines?.(call)).toEqual([])
  // More projects than one page, and than are asked at once.
  fake.pageSize = 3
  fake.routines = Array.from({ length: 8 }, (_, index) => ({ ...NIGHTLY, project: `Project ${index}`, isEnabled: index !== 1 }))
  const found = await reads.routines?.(call) ?? []
  expect(found.map(({ project }) => project)).toEqual(fake.routines.map(({ project }) => project))
  expect(new Set(found.map(routine => routine.id)).size).toBe(8)
  expect(found[1]).toEqual({ ...NIGHTLY, project: "Project 1", isEnabled: false, id: expect.any(String) })
  expect(new Set(fake.calls.flatMap(({ tool }) => tool ?? []))).toEqual(new Set([...id === "mentat" ? ["list_portfolios"] : [], "list_projects", "list_routines"]))
})

test("fuseki: an archived project has no routines to run", async () => {
  const { fake, reads, call } = open("fuseki")
  fake.routines = [{ ...NIGHTLY, project: "Old" }, { ...NIGHTLY, project: "Current" }]
  fake.archived = "Old"
  expect(await reads.routines?.(call)).toMatchObject([{ project: "Current" }])
})

test.each(IDS)("%s: every project is listed, and one that nobody works in any more as closed", async id => {
  const { fake, reads, call } = open(id)
  const [first, second] = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"]
  fake.projects = [{ id: first, name: "Open", records: [] }, { id: second, name: "Old", records: [], closed: true }]
  // Benevox has channels, and closes none.
  expect(await reads.projects(call)).toEqual([{ id: first, name: "Open" }, { id: second, name: "Old", ...(id !== "benevox" && { closed: true }) }])
})

test.each(WITH_ROUTINES)("%s: a refused or failed read never looks like an empty list", async id => {
  const { fake, reads, call } = open(id)
  fake.routines = [{ ...NIGHTLY, project: "Project" }]
  fake.brokenTool = "list_routines"
  await expect(reads.routines?.(call)).rejects.toThrow("list_routines answered UPSTREAM_UNAVAILABLE")
  fake.agent = "noOrganisation"
  await expect(reads.routines?.(call)).rejects.toThrow(Forbidden)
})
