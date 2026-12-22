import { AccountNews } from "../application/account-news.ts"
import type { RoutineJob } from "../application/routine-runner.ts"
import { LineTools } from "../infrastructure/access/line-tools.ts"
import { safeCause } from "../infrastructure/safe-cause.ts"
import type { SessionDesks } from "../infrastructure/session/session-links.ts"
import { ProductDesk } from "../presentation/product-desk.ts"
import type { ProductSite } from "./product-lines.ts"

type RunSite = Pick<ProductSite, "line" | "access">

/**
 * The tools of one routine's run: each product's own, and none of Workbench's, so its agent can't see or move the page,
 * the tabs or the terminal. All of a run acts as the same accounts. In the product of the routine that is the account
 * the start was claimed as, and elsewhere the one that is signed in when the run begins. The sites are asked for that one,
 * because without a window nobody else did. A site that gives no answer leaves the run without its product.
 */
export async function serveRun({ product, account }: Pick<RoutineJob, "product" | "account">, sites: readonly RunSite[], version: string, signal: AbortSignal): Promise<SessionDesks> {
  const news = new AccountNews()
  const nobody = () => undefined
  const failed = (error: unknown) => console.error(`a routine's tools failed: ${safeCause(error)}`)
  const accounts = await Promise.all(sites.map(async ({ line, access }) => {
    if (line.product.id === product) return account
    const pass = await access.pass(signal).catch((error: unknown) => { if (!signal.aborted) failed(error) })
    return pass?.account.id
  }))
  return Object.fromEntries(sites.flatMap(({ line }, index) => {
    const only = accounts[index]
    if (only === undefined) return []
    return [[line.product.id, new ProductDesk({
      version, news, failed,
      // The page that the member looks at stays as it is.
      tools: new LineTools({ line, account: only, saved: nobody, changing: nobody, failed: nobody }),
    })]]
  }))
}
