import type { ElectronApplication } from "@playwright/test"

import { expect, test } from "../e2e/workbench.ts"
import { Collector } from "../fixtures/collector.ts"
import { CLAUDE_VERSION } from "../fixtures/publishers.ts"
import { accountOf, LIVE_PRODUCTS, refuseWrites, signInWith, type LiveProduct } from "./accounts.ts"
import { siteOf } from "./steps.ts"

test.use({ network: true })

/** The key of the account that the product's own token names. */
function subjectKey(app: ElectronApplication, { id, session: address }: LiveProduct): Promise<string> {
  return app.evaluate(async ({ session }, [product, url]) => {
    const answer = await session.fromPartition(`persist:${product}`).fetch(url, { credentials: "include", cache: "no-store" })
    const { accessToken } = await answer.json() as { accessToken: string }
    const { sub } = JSON.parse(Buffer.from(accessToken.split(".")[1] ?? "", "base64url").toString("utf8")) as { sub: string }
    const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${product}:${sub}`))
    return Buffer.from(bytes).toString("hex")
  }, [id, address] as const)
}

test("#40 a member of each real product counts as active under a pseudonym of the account its sign-in names", async ({ computer, start }) => {
  const collector = await Collector.start()
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true })
  const { app, window } = await start({ WORKBENCH_TRACKING_URL: collector.address })
  await refuseWrites(app)
  await window.getByRole("button", { name: "Continue" }).click()
  await expect(window.locator(".status [role=status]")).toHaveText("Claude Code ready")
  for (const [index, product] of LIVE_PRODUCTS.entries()) {
    if (index > 0) await window.getByRole("button", { name: "Sign in to another product" }).click()
    await window.getByRole("button", { name: `Sign in to ${product.label}` }).click()
    const site = await siteOf(app, product)
    await site.locator("#username").waitFor()
    await signInWith(product, site)
    await expect.poll(() => collector.kinds().filter(kind => kind === "active").length, { timeout: 45_000 }).toBe(index + 1)
    const event = collector.events.at(-1)
    const key = await subjectKey(app, product)
    expect(event?.kind === "active" && event.memberKey === key, `${product.label} names the account of its agent server`).toBe(true)
    const names = await accountOf(app, product)
    expect(names.length).toBeGreaterThan(0)
    const sent = collector.received.map(({ body, headers }) => JSON.stringify(headers) + body).join("\n").toLowerCase()
    expect(names.some(name => sent.includes(name.toLowerCase())), `${product.label} names nobody`).toBe(false)
  }
  await collector.stop()
})
