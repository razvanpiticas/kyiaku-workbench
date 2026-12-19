import { execFile } from "node:child_process"
import { rm, writeFile } from "node:fs/promises"
import { hostname, userInfo } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"

import { pseudonym } from "../../apps/desktop/src/infrastructure/tracking.ts"
import { COHORT, REPEATED, WEEK } from "../fixtures/cohort.ts"
import { Collector } from "../fixtures/collector.ts"
import type { Computer } from "../fixtures/computer.ts"
import { MEMBER_ID } from "../fixtures/product-realm.ts"
import { CLAUDE_VERSION, CODEX_VERSION } from "../fixtures/publishers.ts"
import { AGENTS, connectAgent, dataOf } from "./agent-session.ts"
import { changes } from "./line.ts"
import { expect, leave, row, screen, siteOf, test as workbench } from "./workbench.ts"

const REPORT = join(import.meta.dirname, "..", "..", "apps", "desktop", "src", "usage-report.ts")
const shot = (name: string) => `artifacts/screens/metrics-${name}.png`
const run = promisify(execFile)

const test = workbench.extend<{ collector: Collector }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright reads the fixture's dependencies from this pattern.
  collector: async ({}, use) => {
    const collector = await Collector.start()
    await use(collector)
    await collector.stop()
  },
})

const sendTo = ({ address }: Collector) => ({ WORKBENCH_TRACKING_URL: address })

/** Reads the report the way an analyst does. */
async function report(computer: Computer, { week, mark = "", events, agentUses }: { week?: string, mark?: string, events: readonly object[], agentUses: readonly object[] }): Promise<string> {
  const files = [[join(computer.home, "events.jsonl"), events], [join(computer.home, "agent-uses.jsonl"), agentUses]] as const
  for (const [file, lines] of files) await writeFile(file, mark + lines.map(line => JSON.stringify(line)).join("\n"))
  const { stdout } = await run(process.execPath, [REPORT, ...(week === undefined ? [] : ["--week", week]), ...files.map(([file]) => file)])
  return stdout.replaceAll("\r\n", "\n")
}

test("#40 setup exits and first sessions of two installations are measured, and nothing personal is sent", async ({ collector, computer, products, start }) => {
  // Somebody gets an agent, doesn't sign it in and leaves.
  await computer.install("codex", { version: CODEX_VERSION })
  const left = await start(sendTo(collector))
  await expect(row(left.window, "codex")).toContainText(/Installed.*Sign in/)
  await expect.poll(() => collector.events.map(event => event.kind === "step" ? event.stage : event.kind)).toEqual(["installed", "opened", "agentInstalled"])
  await leave(left.app)

  // The next installation knows nothing of the one before it.
  await rm(computer.data, { recursive: true, force: true })
  await computer.install("codex", { version: CODEX_VERSION, signedIn: true, email: "robin@example.test" })
  const { app, window } = await start(sendTo(collector))
  await products.serve(app, "mentat")
  await window.getByRole("radio", { name: "Codex" }).click()
  await window.getByRole("button", { name: "Continue" }).click()
  const terminal = screen(window, "Codex terminal")
  await expect(terminal).toContainText("> ")
  await expect.poll(() => collector.kinds().slice(3)).toEqual(["installed", "step", "step", "session"])
  await window.keyboard.type("rename the Big spenders segment\r")
  await expect(terminal).toContainText("you said rename the Big spenders segment")

  await window.getByRole("button", { name: "Sign in to Mentat" }).click()
  await expect.poll(() => siteOf(app, products.mentat)?.getByRole("heading").textContent()).toBe("Sign in")
  await siteOf(app, products.mentat)?.evaluate(() => document.querySelector<HTMLElement>("#continue")?.click())
  await expect(window.locator(".status .connected")).toHaveText("1 product connected")
  await expect.poll(() => collector.kinds().slice(7)).toEqual(["active"])
  await window.keyboard.press("Tab")
  await window.screenshot({ path: shot("working") })
  await leave(app)

  // Another start isn't another installation.
  const again = await start(sendTo(collector))
  await expect(again.window.getByRole("button", { name: "Start session" })).toBeVisible()
  await leave(again.app)
  expect(collector.kinds()).toHaveLength(8)
  expect(new Set(collector.events.map(({ installation }) => installation)).size).toBe(2)

  const memberKey = pseudonym(`mentat:${MEMBER_ID}`)
  const atUtc = new Date().toISOString()
  expect((await report(computer, { events: collector.events, agentUses: [{ memberKey, atUtc }] })).split("\n").slice(1)).toEqual([
    "Weekly use of Workbench    100% (1 of 1 agent users)",
    "Reached a first session    50% (1 of 2 new installations)",
    "Last setup step without it agent installed 1",
    "Changes shown in place     No data",
    "",
  ])

  // The collector already refused every event with an unknown field. The requests say nothing more than the events.
  const settings = await computer.settings() as { deviceId: string }
  const sent = collector.received.flatMap(({ body, headers }) => [headers, JSON.parse(body) as object].flatMap(Object.values)).join("\n")
  for (const secret of [
    "spenders", "robin", "example", "mentat", "codex", settings.deviceId, MEMBER_ID, hostname(), userInfo().username, computer.home,
  ]) expect(sent.toLowerCase(), "An event or its request holds something personal").not.toContain(secret.toLowerCase())
  for (const { method, headers } of collector.received) {
    expect(method).toBe("POST")
    expect(headers).not.toHaveProperty("cookie")
    expect(headers).not.toHaveProperty("authorization")
  }
})

test("#40 a session whose agent uses the products counts the agent's own account, and sends nothing it read", async ({ collector, computer, products, start }) => {
  test.skip(process.platform === "linux", "The container has no keyring, so an agent has no access to count")
  const [, codex] = AGENTS
  const project = { id: "11111111-1111-4111-8111-111111111111", name: "Secret launch", records: ["Big spenders"] }
  const agentAccount = "0a5d1c1e-8a0e-4b52-9d53-6f0f4a0c7b11"
  products.mentat.projects = [project]
  products.mentat.account = agentAccount
  const { app, window } = await connectAgent({ computer, products, start: () => start(sendTo(collector)) }, codex, ["mentat"])
  const activeKeys = () => collector.events.flatMap(event => event.kind === "active" ? [event.memberKey] : [])
  const [member, agent] = [MEMBER_ID, agentAccount].map(account => pseudonym(`mentat:${account}`))
  await expect.poll(activeKeys).toContain(member)
  for (let turn = 0; turn < 2; turn += 1) {
    const answer = dataOf(await computer.ask(codex.command, "mentat_list_work_items", { request: { projectId: project.id } }))
    expect(answer).toMatchObject({ outcome: "answered", answer: { records: project.records } })
  }
  await expect.poll(activeKeys).toEqual([member, agent])
  await window.keyboard.type("exit 0\r")
  await expect(window.getByRole("button", { name: "Start session" })).toBeVisible()
  await leave(app)

  expect(collector.kinds().filter(kind => kind === "session")).toHaveLength(1)
  const agentUses = [{ memberKey: agent, atUtc: new Date().toISOString() }]
  expect(await report(computer, { events: collector.events, agentUses })).toContain("100% (1 of 1 agent users)")
  const { secret } = await computer.link(codex.command)
  const sent = collector.received.map(({ body, headers }) => JSON.stringify(headers) + body).join("\n").toLowerCase()
  for (const personal of [project.name, project.id, ...project.records, "list_work_items", "agent@example.test", agentAccount, secret]) {
    expect(sent, "An event or its request holds something of the session").not.toContain(personal.toLowerCase())
  }
})

test("#40 a change counts as saved, as shown once its own record is outlined, and an approved delete counts as neither", async ({ collector, computer, products, start }) => {
  test.skip(process.platform === "linux", "The container has no keyring, so an agent has no access to change anything with")
  const [claude] = AGENTS
  products.fuseki.projects = [{ id: "KWB", name: "Workbench", records: [] }]
  products.fuseki.records.set("KWB-1", { title: "Big spenders", draws: "<h1>Nothing here is marked</h1>" })
  products.fuseki.records.set("KWB-2", { title: "Old launch" })
  const { app, window } = await connectAgent({ computer, products, start: () => start(sendTo(collector)) }, claude, ["fuseki"])
  const ask = (tool: string, input: object) => computer.ask(claude.command, tool, input)
  const writes = () => collector.events.flatMap(event => event.kind === "saved" || event.kind === "shown" ? [event] : [])
  const shareShown = async () => /^Changes shown in place +(.+)$/m.exec(await report(computer, { events: collector.events, agentUses: [] }))?.[1]

  await ask("fuseki_create_work_item", { request: { projectKey: "KWB", title: "Secret launch" } })
  await expect.poll(() => writes().map(({ kind }) => kind)).toEqual(["saved", "shown"])
  const [saved, shown] = writes()
  expect([shown?.runId, shown?.eventId.slice("shown".length)]).toEqual([saved?.runId, saved?.eventId.slice("saved".length)])
  expect(await shareShown()).toBe("100% (1 of 1 writing runs)")

  // Its page opens, and nothing on it can be outlined.
  const rename = { request: { referenceCode: "KWB-1", title: "Bigger spenders" } }
  await ask("fuseki_update_work_item", rename)
  await expect(changes(window).last()).toContainText("can’t be marked", { timeout: 30_000 })
  // Looking at a record changes nothing, and neither does a delete that the member approves.
  expect((await ask("show", { webUrl: products.fuseki.addressOf("KWB-2") })).isError).toBeFalsy()
  const removal = ask("fuseki_delete_work_item", { request: { referenceCode: "KWB-2" } })
  const confirm = window.locator(".approval").getByRole("button", { name: "Delete", exact: true })
  await expect(confirm).toBeEnabled()
  await confirm.click()
  expect(dataOf(await removal)).toMatchObject({ outcome: "answered", answer: { state: "deleted" } })
  expect(products.fuseki.records.get("KWB-2")).toBeUndefined()
  await expect.poll(() => writes().map(({ kind }) => kind)).toEqual(["saved", "shown", "saved"])
  expect(new Set(writes().map(({ runId }) => runId)).size).toBe(1)
  await expect(changes(window)).toHaveCount(3)

  // The next session is another run. Its only change is never seen.
  await window.getByRole("region", { name: "Claude Code terminal" }).getByRole("textbox").focus()
  await window.keyboard.type("exit 0\r")
  await window.getByRole("button", { name: "Start session" }).click()
  await expect(changes(window)).toHaveCount(0)
  await expect(screen(window, "Claude Code terminal")).toContainText("> ")
  await ask("fuseki_update_work_item", rename)
  await expect.poll(() => new Set(writes().map(({ runId }) => runId)).size).toBe(2)
  await leave(app)
  expect(writes().map(({ kind }) => kind)).toEqual(["saved", "shown", "saved", "saved"])
  expect(await shareShown()).toBe("50% (1 of 2 writing runs)")
  const sent = collector.received.map(({ body, headers }) => JSON.stringify(headers) + body).join("\n").toLowerCase()
  for (const personal of ["secret", "spenders", "launch", "kwb", "fuseki", "work_item"]) {
    expect(sent, "An event or its request holds something of a change").not.toContain(personal)
  }
})

test("#40 an account whose site came back to its sign-in page counts as nobody", async ({ collector, computer, products, start }) => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true })
  products.mentat.member = "member"
  const { app, window } = await start(sendTo(collector))
  await products.serve(app, "mentat")
  await window.getByRole("button", { name: "Set up later" }).click()
  await window.getByRole("button", { name: "Sign in to Mentat" }).click()
  const connected = window.locator(".status .connected")
  await expect(connected).toHaveText("1 product connected")
  products.mentat.member = "signedOut"
  await siteOf(app, products.mentat)?.evaluate(() => { location.href = "/dashboard/x" })
  await expect(connected).toHaveText("No products connected")
  await window.getByRole("button", { name: "Agents and tools" }).click()
  await window.getByRole("button", { name: "Continue" }).click()
  await expect(screen(window, "Claude Code terminal")).toContainText("> ")
  await window.keyboard.type("hello\r")
  await expect.poll(() => collector.kinds()).toContain("session")
  await leave(app)
  expect(collector.kinds()).not.toContain("active")
})

test("#40 a destination that fails or says nothing never disturbs the member, and gets the events later", async ({ collector, computer, start }) => {
  collector.status = 0
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true })
  const { app, window } = await start(sendTo(collector))
  await window.getByRole("button", { name: "Continue" }).click()
  const terminal = screen(window, "Claude Code terminal")
  await expect(terminal).toContainText("> ")
  await window.keyboard.type("hello\r")
  await expect(terminal).toContainText("you said hello")
  // Three tries of two seconds later the app has given up for now, and says nothing about it.
  await expect.poll(() => collector.received.length, { timeout: 15_000 }).toBe(3)
  await window.waitForTimeout(2500)
  expect(await window.getByRole("alert").count()).toBe(0)
  await window.screenshot({ path: shot("destination-silent") })

  collector.status = 202
  await window.keyboard.type("exit 0\r")
  await window.getByRole("button", { name: "Start session" }).click()
  await expect.poll(() => collector.kinds()).toEqual(["installed", "step", "step", "session", "session"])

  // Leaving doesn't wait for an answer either.
  collector.status = 0
  const before = collector.received.length
  await window.keyboard.type("exit 0\r")
  await window.getByRole("button", { name: "Start session" }).click()
  await expect.poll(() => collector.received.length).toBe(before + 1)
  const started = Date.now()
  await leave(app)
  expect(Date.now() - started).toBeLessThan(5000)
})

test("#40 without a destination, or with a wrong one, the app works and sends nothing", async ({ collector, computer, start }) => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true })
  for (const env of [{}, { WORKBENCH_TRACKING_URL: collector.address.replace("http://", "http://me:hunter2@") }]) {
    const { app, window } = await start(env)
    let output = ""
    app.process().stderr?.on("data", (data: Buffer) => { output += data.toString("utf8") })
    await window.getByRole("button", { name: /^(Continue|Start session)$/ }).click()
    await expect(screen(window, "Claude Code terminal")).toContainText("> ")
    await leave(app)
    expect(output).not.toContain("hunter2")
  }
  expect(collector.received).toEqual([])
})

test("#40 the analyst's report gives the four measures of the cohort, whatever was repeated, and says when there is no data", async ({ computer }) => {
  const expected = `Week from ${WEEK} (UTC)
Weekly use of Workbench    66.7% (2 of 3 agent users)
Reached a first session    50% (2 of 4 new installations)
Last setup step without it setup opened 1, agent installed 1
Changes shown in place     66.7% (2 of 3 writing runs)
`
  expect(await report(computer, COHORT)).toBe(expected)
  expect(await report(computer, REPEATED)).toBe(expected)
  // Windows PowerShell puts a byte order mark before the first line of a file.
  expect(await report(computer, { ...COHORT, mark: "\uFEFF" })).toBe(expected)
  // Any day names its week.
  expect(await report(computer, { ...COHORT, week: "2026-12-17" })).toBe(expected)
  expect(await report(computer, { week: WEEK, events: [], agentUses: [] })).toBe(`Week from ${WEEK} (UTC)
Weekly use of Workbench    No data
Reached a first session    No data
Last setup step without it No data
Changes shown in place     No data
`)
  // An event with anything else in it is refused instead of counted.
  await expect(report(computer, { ...COHORT, events: [{ ...COHORT.events[0], title: "Big spenders" }] })).rejects.toThrow(/Line 1 of .* isn't valid/)
})
