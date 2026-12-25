import { SESSION_SERVER } from "@workbench/contracts"
import { agentPage, PRODUCTS } from "@workbench/products"
import { app } from "electron"

import { AccountNews } from "../application/account-news.ts"
import { Compare } from "../application/compare.ts"
import type { ProjectPage } from "../application/editor/agent-tools.ts"
import { PageTools } from "../application/page-tools.ts"
import type { Questions } from "../application/questions.ts"
import type { RealmAccess } from "../application/realm-access.ts"
import type { RevealChange } from "../application/reveal-change.ts"
import { LineTools } from "../infrastructure/access/line-tools.ts"
import type { ProductLine } from "../infrastructure/access/product-line.ts"
import { LineSource } from "../infrastructure/access/product-source.ts"
import { safeCause } from "../infrastructure/safe-cause.ts"
import type { SessionDesks } from "../infrastructure/session/session-links.ts"
import type { SiteDebuggers } from "../infrastructure/views/debugger.ts"
import type { SiteOverlays } from "../infrastructure/views/overlay.ts"
import { Bridge, type VideoActions } from "../presentation/bridge.ts"
import { ProductDesk } from "../presentation/product-desk.ts"
import type { AgentVideos } from "./editor.ts"

interface SessionParts {
  readonly lines: readonly ProductLine[]
  readonly realms: RealmAccess
  readonly reveals: RevealChange
  readonly questions: Questions
  readonly debuggers: SiteDebuggers
  readonly overlays: SiteOverlays
  /** The tab of the console that the agent works in. */
  readonly session: string
  readonly inFront: () => boolean
  /** Missing in a Workbench that offers no video tools. */
  readonly videos: AgentVideos | undefined
}

/** The tools of one session: the page the member sees, and each product's own as the account that is signed in there. */
export function serveSession({ lines, realms, reveals, questions, debuggers, overlays, session, inFront, videos }: SessionParts): SessionDesks {
  const version = app.getVersion()
  const news = new AccountNews()
  const failed = (error: unknown) => console.error(`a session's tools failed: ${safeCause(error)}`)
  const records = reveals.of(session)
  const pages = new PageTools({
    realms,
    drivers: debuggers.use(),
    marks: overlays,
    session,
    reveals: records,
    inFront,
    findPage: webUrl => agentPage(PRODUCTS, webUrl),
    log: { failure: error => console.error(`using a page for an agent failed: ${safeCause(error)}`) },
  })
  return {
    [SESSION_SERVER]: new Bridge({ version, pages, failed, lists: records, questions: questions.of(session), videos: videos && actionsOn(videos, pages, lines), compare: new Compare(lines.map(line => new LineSource(line)), news) }),
    ...Object.fromEntries(lines.map(line => [line.product.id, new ProductDesk({
      version, news, failed,
      tools: new LineTools({
        line, saved: change => pages.saved(change), changing: () => realms.outdated(line.product.id, "changed"),
        failed: (product, error) => console.error(`naming a change of ${product} failed: ${safeCause(error)}`),
      }),
    })])),
  }
}

/** The videos of this computer, through the page that this session uses. It stays with what the member sees. */
function actionsOn({ tools, projectPage }: AgentVideos, pages: PageTools, lines: readonly ProductLine[]): VideoActions {
  const line = lines.find(({ product }) => product.videos)
  if (!line) throw new Error("No product edits videos")
  const page: ProjectPage = {
    open: async (projectId, signal) => {
      const webUrl = projectPage(projectId)
      const view = await pages.currentView(signal)
      return view.ok && isAt(view.value.address, webUrl) ? view : pages.run([{ action: "navigate", webUrl }], false, signal)
    },
  }
  return {
    isOffered: async signal => await line.catalogue(signal) !== undefined,
    watch: watcher => line.watch(watcher),
    transcribe: (input, signal) => tools.transcribe(input, page, signal),
    export: (input, signal) => tools.export(input, page, signal),
    follow: (exportId, signal) => tools.follow(exportId, signal),
    lookAt: (input, signal) => tools.lookAt(input, page, signal),
    listFiles: (input, signal) => tools.listFiles(input, signal),
  }
}

function isAt(address: string, page: string): boolean {
  const { origin, pathname } = new URL(address)
  return `${origin}${pathname}` === page
}
