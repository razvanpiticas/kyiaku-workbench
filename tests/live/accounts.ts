import type { ElectronApplication, Page } from "@playwright/test"
import { PRODUCTS, type ProductDescriptor } from "@workbench/products"

/** A live product and its own test login, which stays inside this process. */
export interface LiveProduct extends ProductDescriptor {
  readonly username: string
  readonly password: string
}

/** Read from variables such as MENTAT_UI_USERNAME. Load them with `node --env-file`. */
export const LIVE_PRODUCTS: readonly LiveProduct[] = PRODUCTS.map(product => ({
  ...product,
  username: required(`${product.id.toUpperCase()}_UI_USERNAME`),
  password: required(`${product.id.toUpperCase()}_UI_PASSWORD`),
}))

function required(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} isn't set`)
  return value
}

/**
 * Stops and notes everything a site sends to its services except reads, so this test can't change a record. Once an agent
 * uses a page, Workbench's own guard takes this listener's place. `refuseServiceWrites` works beside it.
 */
export async function refuseWrites(app: ElectronApplication): Promise<() => Promise<string[]>> {
  await app.evaluate(({ session }, ids) => {
    const writes: string[] = []
    Object.assign(globalThis, { writes })
    for (const id of ids) {
      session.fromPartition(`persist:${id}`).webRequest.onBeforeRequest((details, decide) => {
        const { origin, pathname, host } = new URL(details.url)
        // A test isn't a visitor, so the sites' counters hear nothing of it: Google's, and Cloudflare's and PostHog's on the sites' own addresses.
        if (/(^|\.)(google-analytics|googletagmanager)\.com$/.test(host) || /^\/(cdn-cgi\/rum$|ingest\/)/.test(pathname)) {
          decide({ cancel: true })
          return
        }
        const reads = ["GET", "HEAD", "OPTIONS"].includes(details.method)
        if (!reads) writes.push(`${details.method} ${origin}${pathname}`)
        const { removed } = globalThis as unknown as { removed?: { membership: string, answer: string } }
        if (removed?.membership === details.url) decide({ redirectURL: removed.answer })
        else decide({ cancel: !reads && host.startsWith("gateway.") })
      })
    }
  }, LIVE_PRODUCTS.map(({ id }) => id))
  return () => app.evaluate(() => (globalThis as unknown as { writes: string[] }).writes)
}

/**
 * Fills and sends the product's own sign-in. It runs inside the page, because Playwright would print the values of a
 * failed step, and after a refused provider it would wait for a page that never comes.
 */
export async function signInWith({ label, username, password }: LiveProduct, page: Page): Promise<void> {
  const sent = await page.evaluate(values => {
    const fields = values.map(([id]) => document.getElementById(id))
    for (const [index, [, value]] of values.entries()) {
      const field = fields[index]
      if (!(field instanceof HTMLInputElement)) return false
      field.value = value
    }
    document.querySelector("form")?.requestSubmit()
    return true
  }, [["username", username], ["password", password]] as const)
  if (!sent) throw new Error(`The ${label} sign-in page has no email and password fields`)
}

/** Hides who is signed in before a picture is taken. */
export async function hideAccount(page: Page, { username }: LiveProduct, names: readonly string[]): Promise<void> {
  await page.evaluate(words => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (const word of words) {
        const text = node.nodeValue ?? ""
        if (text.toLowerCase().includes(word.toLowerCase())) node.nodeValue = "•••••"
      }
    }
  }, [...names, username])
}

/** Names of the account the site itself is signed in with. Only compared, never printed. */
export function accountOf(app: ElectronApplication, { id, session: address }: ProductDescriptor): Promise<string[]> {
  return app.evaluate(async ({ session }, [product, url]) => {
    const answer = await session.fromPartition(`persist:${product}`).fetch(url, { credentials: "include", cache: "no-store" })
    const { user } = (await answer.json() ?? {}) as { user?: { name?: string, email?: string } }
    return [user?.email, user?.name].filter(value => value !== undefined)
  }, [id, address] as const)
}
