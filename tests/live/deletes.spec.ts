import { chromium } from "@playwright/test"

import { AGENTS, dataOf, textOf } from "../e2e/agent-session.ts"
import { expect, recordBrowser, screen, test } from "../e2e/workbench.ts"
import { LIVE_PRODUCTS } from "./accounts.ts"
import { connectAgentTo, refuseServiceWrites, signInTo, siteOf } from "./steps.ts"

test.use({ network: true })

const FUSEKI = LIVE_PRODUCTS.find(({ id }) => id === "fuseki")
const [, CODEX] = AGENTS

interface Item { readonly answer: { readonly workItem: { readonly deletedAtUtc: string | null } } }
interface Created { readonly answer: { readonly body: { readonly referenceCode: string } } }
interface Listing { readonly sources: readonly { readonly product: string, readonly projects?: readonly { readonly id: string }[] }[] }

test("#22 #23 an agent deletes its own test items in the live Fuseki, by tool and by the site's button", async ({ computer, start }) => {
  if (!FUSEKI) throw new Error("Fuseki is missing")
  const browser = await chromium.launch({ channel: "msedge" })
  await computer.install(CODEX.command, { version: CODEX.version, signedIn: true })
  const { app, window } = await start()
  const writes = await refuseServiceWrites(app, [FUSEKI], /^DELETE gateway\.fuseki\.dev\/projectmanagement\/work-items\/[\w-]+$/)
  const ask = (tool: string, input?: object) => computer.ask(CODEX.command, tool, input)
  const left = new Set<string>()

  await window.getByRole("radio", { name: CODEX.name }).click()
  await window.getByRole("button", { name: "Set up later" }).click()
  await signInTo(app, window, [FUSEKI])
  const opened = await recordBrowser(app)
  await window.getByRole("button", { name: "Settings" }).click()
  await connectAgentTo(browser, window, FUSEKI, opened)
  await window.getByRole("button", { name: "Continue" }).click()
  await expect(screen(window, `${CODEX.name} terminal`)).toContainText("> ")
  const { sources } = dataOf<Listing>(await ask("list_sources"))
  const projectKey = sources.find(({ product }) => product === FUSEKI.label)?.projects?.[0]?.id
  if (projectKey === undefined) throw new Error("The test account has no project that takes work")

  const create = async (what: string) => {
    const title = `KWB-5 test ${what} ${new Date().toISOString()}`
    const reply = await ask("fuseki_create_work_item", { request: { projectKey, title, itemTypeName: "Epic" } })
    if (reply.isError) throw new Error(`Fuseki created nothing: ${textOf(reply)}`)
    const { answer: { body: { referenceCode } } } = dataOf<Created>(reply)
    left.add(referenceCode)
    test.info().annotations.push({ type: "created", description: `${referenceCode} ${title}` })
    return referenceCode
  }
  const remove = (code: string) => ask("fuseki_delete_work_item", { request: { referenceCode: code } })
  const isDeleted = async (code: string) =>
    dataOf<Item>(await ask("fuseki_get_work_item", { request: { referenceCode: code } })).answer.workItem.deletedAtUtc !== null

  try {
    await test.step("#22 with the product's tool", async () => {
      const code = await create("delete by tool")
      expect(dataOf(await remove(code))).toMatchObject({ product: "Fuseki", outcome: "answered" })
      expect(await isDeleted(code)).toBe(true)
      left.delete(code)
    })

    await test.step("#23 with the site's own button", async () => {
      const code = await create("delete by site")
      await ask("navigate", { webUrl: `https://fuseki.dev/dashboard/items/${code}` })
      const press = async (name: string) => {
        // A page is read as it is drawn, and Fuseki draws some buttons in capitals.
        const find = async () => new RegExp(`\\[(e\\d+-\\d+) [\\w ]+ "${name}"`, "i").exec(dataOf<{ text: string }>(await ask("read_page")).text)?.[1]
        await expect.poll(find, { timeout: 30_000, intervals: [1000] }).toBeDefined()
        return ask("click", { handle: await find() })
      }
      await press("More things to do with this item")
      await press("Delete this item")
      expect((await press("Delete it")).isError).toBeFalsy()
      await expect.poll(() => isDeleted(code)).toBe(true)
      left.delete(code)
      await expect((await siteOf(app, FUSEKI)).getByText("Deleted", { exact: true }).first()).toBeVisible()
      expect((await writes()).filter(write => write.startsWith("DELETE"))).toEqual([`DELETE gateway.fuseki.dev/projectmanagement/work-items/${code}`])
    })
  } finally {
    // Only what this run created.
    for (const code of left) await remove(code)
    await browser.close()
  }
})
