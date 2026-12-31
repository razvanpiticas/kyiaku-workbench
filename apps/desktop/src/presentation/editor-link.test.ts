import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { ABILITIES, EDITOR_LINK_VERSION, EDITOR_QUESTIONS, helloSchema, linkEventSchema, PICTURES_DONE_PERCENT, problemSchema, stretchPortSchema, type Answer, type Hello, type LinkEvent } from "@workbench/contracts"
import type { MessagePortMain, WebContents } from "electron"
import { afterEach, describe, expect, test, vi } from "vitest"

import { EditorLinkDesk, type AbilityAnswers, type Asker } from "./editor-link.ts"

/** The same in Benevox's web client, which keeps the file too. Whoever changes the contract changes both. */
const SHA_256 = "b6e422ed6aefa8f646cb623ac556a6eef438dade207649472bb6359e5d476a65"

interface Exchange {
  readonly name: string
  readonly ask: { readonly v: number, readonly do: keyof typeof EDITOR_QUESTIONS, readonly with: object }
  readonly answer: { readonly ok: true, readonly value: unknown }
}
interface ContractFile {
  readonly contract: number
  readonly picturesDonePercent: number
  readonly questions: readonly Exchange[]
  readonly problems: readonly { readonly name: string, readonly answer: { readonly ok: false, readonly problem: { readonly code: string } } }[]
  readonly events: readonly { readonly name: string, readonly value: unknown }[]
  readonly ports: readonly { readonly name: string, readonly value: unknown }[]
  readonly refused: readonly { readonly name: string, readonly ask: unknown }[]
}

const bytes = await readFile(join(import.meta.dirname, "..", "..", "..", "..", "tests", "fixtures", "editor-link-v1.json"))
const contract = JSON.parse(bytes.toString("utf8")) as ContractFile

/** Asks while the founder presses something, which only the questions that steer an agent need. */
const PAGE: Asker = { isMainFrame: true, origin: "https://benevox.dev", isPressed: true, view: {} }
const [, HELLO] = contract.questions
if (!HELLO) throw new Error("The contract has no hello")
const hello = helloSchema.parse(HELLO.answer.value)
const ASK_HELLO = JSON.stringify(HELLO.ask)
/** What a Workbench with every ability says. The examples of an ability go with it. */
const EVERY = contract.questions.findLast(({ ask }) => ask.do === "hello")
const everyAbility = helloSchema.parse(EVERY?.answer.value)

/** A desk with these answers to every question but hello, whose own is put together from `said`. */
function deskWith({ isMember = () => true, isFoundersTurn = () => true, said = hello, answers = {}, failed = () => undefined }: { isMember?: () => boolean, isFoundersTurn?: (view: object) => boolean, said?: Hello, answers?: Partial<Record<string, unknown>>, failed?: (error: unknown) => void } = {}): EditorLinkDesk {
  return new EditorLinkDesk({
    origin: PAGE.origin, admits: isMember, workbench: said.workbench, place: () => Promise.resolve(said.place), isFoundersTurn, media: { open: () => said.media, close: () => undefined }, tools: () => said.tools ?? undefined, failed,
    hasChip: () => said.hasChip,
    freeBytes: () => said.freeBytes,
    abilities: Object.fromEntries(ABILITIES.filter(ability => said.abilities.includes(ability)).map(ability => {
      // Only this group's handlers belong here. Registering them for every ability hides a missing dispatch group.
      const offered = Object.entries(EDITOR_QUESTIONS).filter(([name, entry]) => entry.ability === ability && Object.hasOwn(answers, name))
      return [ability, Object.fromEntries(offered.map(([name]) => [name, answers[name]])) as AbilityAnswers<typeof ability>]
    })),
  })
}
const read = (answer: string) => JSON.parse(answer) as Answer<unknown>

afterEach(() => { vi.useRealTimers() })

describe("the contract file", () => {
  test("is the one that Benevox keeps, and names every question, problem and event", () => {
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(SHA_256)
    expect(contract.contract).toBe(EDITOR_LINK_VERSION)
    expect(contract.picturesDonePercent).toBe(PICTURES_DONE_PERCENT)
    expect(new Set(contract.questions.map(({ ask }) => ask.do))).toEqual(new Set(Object.keys(EDITOR_QUESTIONS)))
    expect(new Set(contract.problems.map(({ answer }) => answer.problem.code))).toEqual(new Set(problemSchema.shape.code.options))
    expect(new Set(contract.events.map(({ value }) => linkEventSchema.parse(value).kind))).toEqual(new Set(linkEventSchema.options.map(({ shape }) => shape.kind.value)))
  })

  // What a newer Workbench names in its hello is for the page to read. This one never says it.
  test.each(contract.questions.filter(({ answer }) => !JSON.stringify(answer).includes("\"somethingLater\"")).map(exchange => [exchange.name, exchange] as const))("%s: is asked and answered without losing anything", async (_name, { ask, answer }) => {
    const heard: unknown[] = []
    const answers = { [ask.do]: (input: unknown) => {
      heard.push(input)
      return Promise.resolve(answer)
    } }
    const said = ask.do === "hello" ? helloSchema.parse(answer.value) : everyAbility
    expect(read(await deskWith({ said, answers }).answer(JSON.stringify(ask), PAGE))).toEqual(answer)
    if (ask.do !== "hello") expect(heard).toEqual([ask.with])
  })

  test.each(contract.problems.map(({ name, answer }) => [name, answer] as const))("%s: reaches the page as it is", async (_name, answer) => {
    expect(problemSchema.parse(answer.problem)).toEqual(answer.problem)
    const desk = deskWith({ said: everyAbility, answers: { "recordings.pick": () => Promise.resolve(answer) } })
    expect(read(await desk.answer(JSON.stringify({ v: 1, do: "recordings.pick", with: {} }), PAGE))).toEqual(answer)
  })

  test.each(contract.events.map(({ name, value }) => [name, value] as const))("the event %s reads without losing anything", (_name, value) => {
    expect(linkEventSchema.parse(value)).toEqual(value)
  })

  test.each(contract.refused.map(({ name, ask }) => [name, ask] as const))("%s: is refused before anybody works on it", async (_name, ask) => {
    const work = vi.fn()
    await expect(deskWith({ said: everyAbility, answers: { "exports.start": work, "copies.prepare": work, "words.read": work, "agents.send": work, "scenes.open": work } }).answer(JSON.stringify(ask), PAGE)).rejects.toThrow()
    expect(work).not.toHaveBeenCalled()
  })
})

test("the list of requested scene files may be empty and can never include a machine path", async () => {
  const ask = JSON.stringify(contract.questions.find(({ ask }) => ask.do === "scenes.asked")?.ask)
  const answer = (value: string[]) => deskWith({ said: everyAbility, answers: { "scenes.asked": () => Promise.resolve({ ok: true, value }) } }).answer(ask, PAGE)
  expect(read(await answer([]))).toEqual({ ok: true, value: [] })
  for (const path of ["C:/private/one.png", "/private/two.png", "../three.png"]) await expect(answer([path])).rejects.toThrow()
})

describe("who may ask", () => {
  test.each([
    ["the local Benevox", { ...PAGE, origin: "http://localhost:3302" }],
    ["an address that only begins like the product's", { ...PAGE, origin: "https://benevox.dev.elsewhere.test" }],
    ["the product's sign-in", { ...PAGE, origin: "https://keycloak.quantarcane.io" }],
    ["a frame of the product's own", { ...PAGE, isMainFrame: false }],
  ])("%s gets no answer", async (_name, asker) => {
    await expect(deskWith().answer(ASK_HELLO, asker)).rejects.toThrow("Refused a question from another page")
  })

  test("a hello waits until the product confirms the member, and any other question is refused until then", async () => {
    let isMember = false
    const desk = deskWith({ isMember: () => isMember })
    const answer = desk.answer(ASK_HELLO, PAGE)
    await expect(desk.answer(JSON.stringify({ v: 1, do: "exports.list", with: {} }), PAGE)).rejects.toThrow("before the product confirmed the member")
    desk.memberChanged()
    isMember = true
    desk.memberChanged()
    expect(read(await answer)).toEqual(HELLO.answer)
  })

  test("a hello of somebody who is never confirmed ends after 15 seconds", async () => {
    vi.useFakeTimers()
    const refused = expect(deskWith({ isMember: () => false }).answer(ASK_HELLO, PAGE)).rejects.toThrow("didn't confirm the member in time")
    await vi.advanceTimersByTimeAsync(15_000)
    await refused
  })
})

test("no page types into an agent's tab, starts an agent or stops one before the founder pressed something, an agent's own click is no press of theirs, and any page may ask which are open and tell of a new comment", async () => {
  const work = vi.fn(() => Promise.resolve({ ok: true, value: { tabs: [], tabId: null } }))
  const agentsView = {}
  const desk = deskWith({ said: everyAbility, isFoundersTurn: view => view !== agentsView, answers: { "agents.send": work, "agents.start": work, "agents.stop": work, "agents.list": work, "comments.written": () => Promise.resolve({ ok: true, value: null }) } })
  const exampleOf = (name: string) => JSON.stringify(contract.questions.find(({ ask }) => ask.do === name)?.ask)
  for (const name of ["agents.send", "agents.start", "agents.stop"]) await expect(desk.answer(exampleOf(name), { ...PAGE, isPressed: false })).rejects.toThrow("which the founder didn't press")
  for (const name of ["agents.send", "agents.start", "agents.stop"]) await expect(desk.answer(exampleOf(name), { ...PAGE, view: agentsView })).rejects.toThrow("which the founder didn't press")
  expect(work).not.toHaveBeenCalled()
  for (const name of ["agents.list", "comments.written"]) await desk.answer(exampleOf(name), { ...PAGE, isPressed: false })
  expect(work).toHaveBeenCalledOnce()
})

test("a page never hears what broke, which may name a folder of the member", async () => {
  const broken = new Error("ENOENT: no such file or directory, open 'C:\\Users\\ada\\video\\heard.json'")
  const failed = vi.fn()
  const mainFrame = { origin: PAGE.origin }
  const contents = { ipc: { handle: vi.fn<(channel: string, listener: (event: unknown, asked: unknown) => Promise<string>) => void>() }, on: vi.fn(), once: vi.fn(), mainFrame }
  deskWith({ said: everyAbility, answers: { "recordings.sample": () => Promise.reject(broken) }, failed }).attach(contents as unknown as WebContents)
  const ask = contents.ipc.handle.mock.calls.find(([channel]) => channel === "editor:ask")?.[1]
  await expect(ask?.({ senderFrame: mainFrame }, JSON.stringify({ v: 1, do: "recordings.sample", with: {} }))).rejects.toThrow(/^Workbench could not answer\. Its log names the cause\.$/)
  expect(failed.mock.calls).toEqual([[broken]])
})

test("only a page of the product hears an event, and only while its member is confirmed, or one page alone when it is for that one", () => {
  let isMember = true
  const view = (origin: string) => ({ ipc: { handle: vi.fn() }, on: vi.fn(), once: vi.fn(), mainFrame: { origin, isDestroyed: () => false }, send: vi.fn() })
  const crashed = { ...view(PAGE.origin), mainFrame: { isDestroyed: () => true, get origin() { throw new Error("Render frame was disposed") } } }
  const [page, other, signIn] = [view(PAGE.origin), view(PAGE.origin), view("https://keycloak.quantarcane.io")]
  const desk = deskWith({ isMember: () => isMember })
  for (const contents of [crashed, page, other, signIn]) desk.attach(contents as unknown as WebContents)
  desk.tell({ kind: "files" }, other)
  expect([page.send.mock.calls.length, other.send.mock.calls.length]).toEqual([0, 1])
  desk.tell({ kind: "files" })
  isMember = false
  desk.tell({ kind: "files" })
  expect(page.send.mock.calls).toEqual([["editor:event", "{\"kind\":\"files\"}"]])
  expect(signIn.send).not.toHaveBeenCalled()
  expect(crashed.send).not.toHaveBeenCalled()
})

test("a page hears nothing of the finished parts, which Workbench's own Settings show", async () => {
  const tools = { ...everyAbility.tools, finishedParts: { bytes: 3_200_000_000, limitBytes: 20_000_000_000 } }
  const view = { ipc: { handle: vi.fn() }, on: vi.fn(), once: vi.fn(), mainFrame: { origin: PAGE.origin, isDestroyed: () => false }, send: vi.fn<(channel: string, message: string) => void>() }
  const desk = deskWith({ said: { ...everyAbility, tools } as Hello, answers: { "tools.install": () => Promise.resolve({ ok: true, value: tools }) } })
  desk.attach(view as unknown as WebContents)
  desk.tell({ kind: "tools", state: tools } as unknown as LinkEvent)
  const heard = [await desk.answer(ASK_HELLO, PAGE), await desk.answer(JSON.stringify({ v: 1, do: "tools.install", with: {} }), PAGE), ...view.send.mock.calls.map(([, message]) => message)]
  expect(heard).toHaveLength(3)
  for (const message of heard) expect(message).toMatch(/"installedBytes"/)
  expect(heard.join("")).not.toMatch(/finishedParts/)
})

test("the port of a stretch goes to the page that asked, and to nobody else", () => {
  let isMember = true
  const view = (origin: string) => ({ ipc: { handle: vi.fn() }, on: vi.fn(), once: vi.fn(), mainFrame: { origin, isDestroyed: () => false, postMessage: vi.fn() } })
  const [page, other, signIn] = [view(PAGE.origin), view(PAGE.origin), view("https://keycloak.quantarcane.io")]
  const desk = deskWith({ isMember: () => isMember })
  for (const contents of [page, other, signIn]) desk.attach(contents as unknown as WebContents)
  const [example] = contract.ports
  const stretch = stretchPortSchema.parse(example?.value)
  const port = { close: vi.fn() }
  const hand = (asker: object) => desk.hand({ ...PAGE, view: asker }, stretch, port as unknown as MessagePortMain)

  hand(page)
  expect(page.mainFrame.postMessage.mock.calls).toEqual([["editor:port", stretch, [port]]])
  expect(port.close).not.toHaveBeenCalled()
  // The view went on to the sign-in, was never one of the product's, or lost its member meanwhile.
  for (const asker of [signIn, {}]) expect(() => hand(asker)).toThrow("is gone")
  isMember = false
  expect(() => hand(page)).toThrow("is gone")
  expect(port.close).toHaveBeenCalledTimes(3)
  for (const contents of [other, signIn]) expect(contents.mainFrame.postMessage).not.toHaveBeenCalled()
})

test("a question of a newer page, or of an ability that isn't here, is unsupported", async () => {
  const unsupported = { ok: false, problem: { code: "Unsupported" } }
  for (const name of ["somethingLater.list", "toString", "exports.list"]) expect(read(await deskWith().answer(JSON.stringify({ v: 1, do: name, with: {} }), PAGE))).toEqual(unsupported)
})
