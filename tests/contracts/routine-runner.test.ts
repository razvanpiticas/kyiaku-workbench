import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { refusalSchema, RUNNER_CONTRACT, runnerListSchema, runnerRoutineSchema } from "@workbench/products"
import { afterEach, beforeEach, describe, expect, test } from "vitest"

import type { RunnerChoice } from "../../apps/desktop/src/application/routines.ts"
import { nextTime } from "../fixtures/next-time.ts"
import { OTHER_MEMBER } from "../fixtures/product-realm.ts"
import { DESKTOP_2, placeId } from "../fixtures/product-runner.ts"
import { TestSite } from "../fixtures/site.ts"

/** The same in Mentat, Fuseki and Benevox, whose API tests keep the file too. Whoever changes the contract changes all four. */
const SHA_256 = "3aec829a45d57409ba442317fe9901cccdf6a7eef6d5dc7bf55eef33ba5881d2"
const FILE = join(import.meta.dirname, "..", "fixtures", "routine-runner-v1.json")

interface Example {
  readonly name: string
  readonly value: unknown
}

interface ContractFile {
  readonly contract: number
  readonly shapes: Readonly<Record<string, readonly Example[]>>
  readonly refusal: {
    readonly cases: readonly { readonly reason: string, readonly detail: string }[]
    readonly example: Readonly<Record<string, unknown>>
  }
  readonly clock: { readonly next: { readonly cases: readonly { name: string, schedule: string, timeZone: string, afterUtc: string, nextUtc: string | null }[] } }
}

const bytes = await readFile(FILE)
const contract = JSON.parse(bytes.toString("utf8")) as ContractFile
const examples = (shape: string) => (contract.shapes[shape] ?? []).map(({ name, value }) => [name, value] as const)

describe("the contract file", () => {
  test("is the one that the products keep", () => {
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(SHA_256)
    expect(contract.contract).toBe(RUNNER_CONTRACT)
  })

  test.each(examples("RunnerList"))("RunnerList, %s: reads without losing anything", (_name, value) => {
    expect(runnerListSchema.parse(value)).toEqual(value)
  })

  test.each(examples("RunnerRoutine"))("RunnerRoutine, %s: reads without losing anything", (_name, value) => {
    expect(runnerRoutineSchema.parse(value)).toEqual(value)
  })

  test("what a later version adds is left out, and every refusal is told apart", () => {
    const [[, routine] = []] = examples("RunnerRoutine")
    expect(runnerRoutineSchema.parse({ ...routine as object, added: true })).toEqual(routine)
    for (const { reason, detail } of contract.refusal.cases) {
      expect(refusalSchema.parse({ ...contract.refusal.example, reason, detail })).toMatchObject({ reason, detail })
    }
    expect(refusalSchema.safeParse({ ...contract.refusal.example, type: "urn:mentat:business-intelligence:problem:rule-refusal" }).success).toBe(false)
  })

  test.each(contract.clock.next.cases)("the fake products have the same clock: $name", ({ schedule, timeZone, afterUtc, nextUtc }) => {
    expect(nextTime(schedule, timeZone, new Date(afterUtc))).toEqual(nextUtc === null ? undefined : new Date(nextUtc))
  })
})

const NIGHTLY = { project: "Shop", name: "Nightly linker", schedule: "0 1 * * *", timeZone: "Europe/Bucharest", isEnabled: false }
const HERE: RunnerChoice = { computerId: "0199f0d0-0000-7000-8000-0000000000c1", computerName: "DESKTOP-1", agent: "codex", replaces: null }

describe.each(["mentat", "fuseki", "benevox"])("the line to the routines of %s", id => {
  let site: TestSite
  beforeEach(async () => {
    site = await TestSite.create(id)
    site.product.routines = [NIGHTLY]
    site.product.runner.now = () => new Date("2026-12-22T06:10:00Z")
  })
  afterEach(() => site.dispose())

  const signal = new AbortController().signal
  const list = () => site.runner.list(signal)

  test("lists them as the account on the site, and turns one on and off", async () => {
    const { account, product: { label } } = site.product
    expect(await list()).toMatchObject({ ok: true, value: { account, routines: [{ name: "Nightly linker", isOn: false, nextUtc: "2026-12-22T23:00:00.000Z", reportsTo: `the inbox of Shop in ${label}` }] } })

    expect(await site.runner.setRunner(placeId(0), HERE, account.id, signal)).toMatchObject({ ok: true, value: { isOn: true, runner: { computerName: "DESKTOP-1", agent: "codex", account } } })
    expect(await list()).toMatchObject({ value: { routines: [{ isOn: true }] } })
    expect(await site.runner.clearRunner(placeId(0), account.id, signal)).toMatchObject({ ok: true, value: { isOn: false, runner: null } })
    expect(site.product.calls.map(({ method }) => method)).toEqual(expect.arrayContaining(["PUT", "DELETE"]))
    expect(site.failed).not.toHaveBeenCalled()
  })

  test("a routine of another computer is refused in the product's own words, and stays there", async () => {
    site.product.routines = [{ ...NIGHTLY, isEnabled: true, runner: DESKTOP_2 }]
    expect(await site.runner.setRunner(placeId(0), HERE, site.product.account.id, signal)).toEqual({ ok: false, error: { code: "invalid", reason: "This routine runs on DESKTOP-2.", recovery: "retry" } })
    expect(site.product.runner.standing("Nightly linker").runner?.computerName).toBe("DESKTOP-2")
  })

  test("a member who may only read the project changes nothing", async () => {
    site.product.runner.canManage = false
    expect(await list()).toMatchObject({ value: { routines: [{ canManage: false }] } })
    expect(await site.runner.setRunner(placeId(0), HERE, site.product.account.id, signal)).toMatchObject({ error: { code: "denied", reason: "You need permission to manage this project's routines." } })
    expect(site.product.runner.standing("Nightly linker").isOn).toBe(false)
  })

  test("nobody signed in, an account without access, an older server and one that is gone each say what they are", async () => {
    const { label } = site.product.product
    site.signIn(undefined)
    expect(await list()).toEqual({ ok: false, error: { code: "invalid", reason: `Sign in to ${label} to see its routines.`, recovery: "signIn" } })
    site.signIn(site.product.account)

    site.product.agent = "noOrganisation"
    expect(await list()).toMatchObject({ error: { code: "denied", recovery: "review" } })
    site.product.agent = "ready"

    // A later contract is as unknown as none.
    for (const version of [undefined, 2]) {
      site.product.runner.contract = version
      expect(await list()).toEqual({ ok: false, error: { code: "unsupported", reason: `${label}'s server is older than this Workbench, so its routines can't run here yet.`, recovery: "review" } })
    }
    site.product.runner.contract = 1
    expect(await site.runner.clearRunner(placeId(7), site.product.account.id, signal)).toMatchObject({ error: { reason: "This routine isn't there any more." } })

    site.online = false
    expect(await list()).toEqual({ ok: false, error: { code: "offline", reason: `Connection failed. ${label} didn't answer.`, recovery: "retry" } })
    site.online = true
    expect(site.failed).not.toHaveBeenCalled()
    site.product.runner.losesAnswers = true
    expect(await site.runner.setRunner(placeId(0), HERE, site.product.account.id, signal)).toMatchObject({ error: { code: "uncertain", recovery: "retry" } })
    expect(site.failed).toHaveBeenCalledOnce()
  })

  test("nothing changes as another account than the member read it as", async () => {
    const { account } = site.product
    await list()
    site.signIn(OTHER_MEMBER)
    expect(await site.runner.setRunner(placeId(0), HERE, account.id, signal)).toMatchObject({ ok: false, error: { code: "stale" } })
    expect(site.product.runner.standing("Nightly linker")).toEqual({ isOn: false, runner: null })
  })
})
