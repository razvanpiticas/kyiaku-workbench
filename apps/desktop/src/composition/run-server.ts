import { app } from "electron"

import { AccountNews } from "../application/account-news.ts"
import type { RoutineJob } from "../application/routine-runner.ts"
import { LineTools } from "../infrastructure/access/line-tools.ts"
import { safeCause } from "../infrastructure/safe-cause.ts"
import type { SessionDesks } from "../infrastructure/session/session-links.ts"
import { ProductDesk } from "../presentation/product-desk.ts"
import type { ProductSite } from "./product-lines.ts"

/**
 * The tools of one routine's run: each product's own, and none of Workbench's, so its agent can't see or move the page,
 * the tabs or the terminal. All of a run acts as the same accounts. In the product of the routine that is the account
 * the start was claimed as, and elsewhere the one that is signed in when the run begins.
 */
export function serveRun({ product, account }: Pick<RoutineJob, "product" | "account">, sites: readonly ProductSite[]): SessionDesks {
  const version = app.getVersion()
  const news = new AccountNews()
  const nobody = () => undefined
  return Object.fromEntries(sites.flatMap(({ line }) => {
    const { id } = line.product
    const only = id === product ? account : line.account?.id
    if (only === undefined) return []
    return [[id, new ProductDesk({
      version, news,
      failed: error => console.error(`a routine's tools failed: ${safeCause(error)}`),
      // The page that the member looks at stays as it is.
      tools: new LineTools({ line, account: only, saved: nobody, changing: nobody, failed: nobody }),
    })]]
  }))
}
