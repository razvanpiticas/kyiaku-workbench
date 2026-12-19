import { chromium, type ElectronApplication } from "@playwright/test"

import { AGENTS, dataOf, textOf } from "../e2e/agent-session.ts"
import { expect, recordBrowser, screen, test } from "../e2e/workbench.ts"
import { accountOf, hideAccount, LIVE_PRODUCTS, signInWith } from "./accounts.ts"
import { connectAgentTo, picture, refuseServiceWrites, siteOf } from "./steps.ts"

test.use({ network: true })

const FUSEKI = LIVE_PRODUCTS.find(({ id }) => id === "fuseki")
const MENTAT = LIVE_PRODUCTS.find(({ id }) => id === "mentat")
const [, CODEX] = AGENTS

interface Item { readonly answer: { readonly version: number, readonly workItem: { readonly title: string, readonly deletedAtUtc: string | null } } }
interface Created { readonly answer: { readonly body: { readonly referenceCode: string } } }
type Projects = readonly { readonly key: string, readonly archivedAtUtc?: string | null }[]
interface Decided { readonly outcome: string, readonly answer: { readonly state: string } }

/** Lets the next delete arrive at the product and throws its answer away, like a connection that breaks in between. */
const loseDeleteAnswer = (app: ElectronApplication) => app.evaluate(({ session }) => {
  const { webRequest } = session.fromPartition("agent-access")
  const deletes = new Set<number>()
  webRequest.onBeforeRequest(({ id, uploadData }, decide) => {
    const body = (uploadData ?? []).map(({ bytes }) => Buffer.from(bytes).toString("utf8")).join("")
    if (body.includes("\"delete_work_item\"") && body.includes("tools/call")) deletes.add(id)
    decide({ cancel: false })
  })
  webRequest.onHeadersReceived(({ id }, decide) => decide({ cancel: deletes.delete(id) }))
})

test("#31 #32 #33 the live Fuseki deletes only what the member approves, by tool and by its own button", async ({ computer, start }) => {
  if (!FUSEKI || !MENTAT) throw new Error("A product is missing")
  const browser = await chromium.launch({ channel: "msedge" })
  await computer.install(CODEX.command, { version: CODEX.version, signedIn: true })
  const { app, window } = await start()
  const writes = await refuseServiceWrites(app, [FUSEKI])
  const ask = (tool: string, input?: object) => computer.ask(CODEX.command, tool, input)
  const panel = window.locator(".approval")
  const heading = panel.getByRole("heading")
  const left = new Set<string>()

  await window.getByRole("radio", { name: CODEX.name }).click()
  await window.getByRole("button", { name: "Set up later" }).click()
  for (const [index, product] of [MENTAT, FUSEKI].entries()) {
    if (index > 0) await window.getByRole("button", { name: "Sign in to another product" }).click()
    await window.getByRole("button", { name: `Sign in to ${product.label}` }).click()
    const site = await siteOf(app, product)
    await site.locator("#username").waitFor()
    await signInWith(product, site)
    await expect(window.locator(".status .connected")).toHaveText(index === 0 ? "1 product connected" : "2 products connected", { timeout: 45_000 })
  }
  const opened = await recordBrowser(app)
  await window.getByRole("button", { name: "Settings" }).click()
  for (const product of [MENTAT, FUSEKI]) await connectAgentTo(browser, window, product, opened)
  await window.getByRole("button", { name: "Continue" }).click()
  await expect(screen(window, `${CODEX.name} terminal`)).toContainText("> ")
  // Over older versions of the protocol the product wraps a bare list.
  const { answer: listed } = dataOf<{ answer: Projects | { readonly result: Projects } }>(await ask("fuseki_list_projects", {}))
  const projectKey = ("result" in listed ? listed.result : listed).find(({ archivedAtUtc }) => archivedAtUtc == null)?.key
  if (projectKey === undefined) throw new Error("The test account has no project that takes work")

  const create = async (what: string) => {
    const title = `KWB-5 test ${what} ${new Date().toISOString()}`
    const reply = await ask("fuseki_create_work_item", { request: { projectKey, title, itemTypeName: "Epic" } })
    if (reply.isError) throw new Error(`Fuseki created nothing: ${textOf(reply)}`)
    const { answer: { body: { referenceCode } } } = dataOf<Created>(reply)
    left.add(referenceCode)
    test.info().annotations.push({ type: "created", description: `${referenceCode} ${title}` })
    return { code: referenceCode, title }
  }
  const read = async (code: string) => dataOf<Item>(await ask("fuseki_get_work_item", { request: { referenceCode: code } })).answer
  const remove = async (code: string) => ({ reply: ask("fuseki_delete_work_item", { request: { referenceCode: code } }) })
  const decided = async ({ reply }: { reply: ReturnType<typeof ask> }) => JSON.parse(textOf(await reply)) as Decided
  const approve = async () => {
    await expect(panel.getByRole("button", { name: "Delete", exact: true })).toBeEnabled({ timeout: 20_000 })
    await panel.getByRole("button", { name: "Delete", exact: true }).click()
  }
  const isDeleted = async (code: string) => (await read(code)).workItem.deletedAtUtc !== null
  const look = async (name: string) => {
    const names = await accountOf(app, FUSEKI)
    const site = await siteOf(app, FUSEKI)
    for (const page of [window, site]) await hideAccount(page, FUSEKI, names)
    await picture(browser, app, window, site, name)
  }

  try {
    await test.step("#31 declined by tool, it stays. #32 approved, it is gone once", async () => {
      const { code, title } = await create("approval by tool")
      await ask("navigate", { webUrl: `https://fuseki.dev/dashboard/items/${code}` })
      const first = await remove(code)
      await expect(heading).toHaveText(`Delete “${title}”?`, { timeout: 20_000 })
      await expect(panel).toContainText(code)
      await expect(panel.getByRole("button", { name: "Delete", exact: true })).toBeEnabled()
      await window.waitForTimeout(3000)
      await look("31-waiting")
      await panel.getByRole("button", { name: "Cancel" }).click()
      expect((await decided(first)).answer.state).toBe("cancelled")
      expect(await isDeleted(code)).toBe(false)

      const second = await remove(code)
      await approve()
      expect(await decided(second)).toMatchObject({ outcome: "answered", answer: { state: "deleted" } })
      await expect(heading).toHaveText("Deleted")
      expect(await isDeleted(code)).toBe(true)
      left.delete(code)
      // One change set, ended, names the approved delete.
      const sets = textOf(await ask("fuseki_list_change_sets", { request: { projectKey } }))
      expect(sets.split(`Delete ${code} after the member approved it`)).toHaveLength(2)
      // Deleted items can't be asked for again.
      expect(textOf(await ask("fuseki_delete_work_item", { request: { referenceCode: code } }))).toContain("no such record")
    })

    await test.step("#31 #32 pressed on the site, its own request never leaves", async () => {
      const { code, title } = await create("approval by site")
      await ask("navigate", { webUrl: `https://fuseki.dev/dashboard/items/${code}` })
      const press = async (name: string) => {
        const find = async () => new RegExp(`\\[(e\\d+-\\d+) [\\w ]+ "${name}"`).exec(dataOf<{ text: string }>(await ask("read_page")).text)?.[1]
        await expect.poll(find, { timeout: 30_000, intervals: [1000] }).toBeDefined()
        return ask("click", { handle: await find() })
      }
      const pressDelete = async () => {
        await press("More things to do with this item")
        await press("Delete this item")
        return press("Delete it")
      }
      expect(textOf(await pressDelete())).toContain(`asked the member about “${title}” in its console. Nothing is deleted yet.`)
      await expect(heading).toHaveText(`Delete “${title}”?`)
      await look("31-site-waiting")
      await panel.getByRole("button", { name: "Cancel" }).click()
      await expect(heading).toHaveText("Cancelled")
      expect(await isDeleted(code)).toBe(false)

      await pressDelete()
      await approve()
      await expect(heading).toHaveText("Deleted", { timeout: 30_000 })
      expect(await isDeleted(code)).toBe(true)
      left.delete(code)
      // The page that the agent used shows the product's own word for it now.
      await expect((await siteOf(app, FUSEKI)).getByText("Deleted", { exact: true }).first()).toBeVisible({ timeout: 30_000 })
      await look("32-site-deleted")
      expect((await writes()).filter(write => write.startsWith("DELETE"))).toEqual([])
    })

    await test.step("#33 an edit after the question makes the approval worthless", async () => {
      const { code, title } = await create("stale approval")
      const waiting = await remove(code)
      await expect(heading).toHaveText(`Delete “${title}”?`, { timeout: 20_000 })
      const { version } = await read(code)
      expect((await ask("fuseki_update_work_item", { request: { referenceCode: code, expectedVersion: version, estimate: 3 } })).isError).toBeFalsy()
      await approve()
      await expect(heading).toHaveText("Review the record again before deleting.", { timeout: 20_000 })
      expect((await decided(waiting)).answer.state).toBe("stale")
      expect(await isDeleted(code)).toBe(false)
      await look("33-stale")

      // A fresh question counts again. This time the product's answer gets lost on the way back.
      await loseDeleteAnswer(app)
      const again = await remove(code)
      await approve()
      await expect(heading).toHaveText("Checking outcome…", { timeout: 30_000 })
      expect(await decided(again)).toMatchObject({ outcome: "answered", answer: { state: "deleted" } })
      await expect(heading).toHaveText("Deleted")
      expect(await isDeleted(code)).toBe(true)
      left.delete(code)
    })

    await test.step("Mentat offers this account no delete, so nobody is asked", async () => {
      const tools = (await computer.ask(CODEX.command)).tools?.map(({ name }) => name) ?? []
      expect(tools).toContain("fuseki_delete_work_item")
      // Once the login may delete there, this fails and asks for the same walk as in Fuseki.
      expect(tools).not.toContain("mentat_delete_entry")
      expect((await ask("mentat_delete_entry", { request: { projectId: "00000000-0000-4000-8000-000000000000", entryId: "00000000-0000-4000-8000-000000000000", canvasVersion: 1 } })).isError).toBe(true)
    })
  } finally {
    // Only what this run created, and through the same question.
    for (const code of left) {
      if (await isDeleted(code)) continue
      const cleared = await remove(code)
      await approve()
      test.info().annotations.push({ type: "cleared", description: `${code} ${(await decided(cleared)).answer.state}` })
    }
    await browser.close()
  }
})
