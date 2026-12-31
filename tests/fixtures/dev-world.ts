import { writeFile } from "node:fs/promises"
import { join } from "node:path"

import { CLAUDE_VERSION, CODEX_VERSION, recordedPublishers } from "./publishers.ts"
import { Computer } from "./computer.ts"
import { ProductRealm, RealmServer } from "./product-realm.ts"
import { DESKTOP_2 } from "./product-runner.ts"

/** Nobody listens there, so a request without a fake answer fails like a lost connection instead of reaching a live site. */
export const NO_NETWORK = "--proxy-server=http://127.0.0.1:9"

/** What the app's side of the fake world needs: where the fakes answer, and which partitions they serve. */
export interface WorldLink {
  readonly server: string
  readonly sites: readonly { readonly partition: string, readonly landing: string }[]
  readonly tools: readonly string[]
  /** A file with the publishers' recorded answers, by address, in base64. */
  readonly publishers: string
}

export interface DevWorld {
  readonly computer: Computer
  readonly realms: Readonly<Record<"mentat" | "fuseki" | "benevox", ProductRealm>>
  readonly link: WorldLink
  stop(): Promise<void>
}

/** The hook that connects a running Workbench to the fakes, loaded into Electron before Workbench's own code. */
export const WORLD_HOOK = join(import.meta.dirname, "dev-world.mjs")
export const WORLD_VARIABLE = "WORKBENCH_DEV_WORLD"

const MENTAT_PROJECT = "11111111-1111-4111-8111-111111111111"
const NIGHTLY = { schedule: "0 2 * * *", timeZone: "Europe/Bucharest", isEnabled: false }
const RUNS = { ...NIGHTLY, isEnabled: true, runner: DESKTOP_2 }
/** The report of a routine's last run. */
const RAN = { startId: "0199f0d0-0000-7000-8000-0000000000d1", kind: "Scheduled", state: "Completed", reason: null, endedBy: null, atUtc: "2026-12-21T00:04:00Z", url: "https://mentat.business/dashboard/business-intelligence/runs?runId=1" } as const
/** What goes on now, as another computer does it. */
const NOW = { startId: "0199f0d0-0000-7000-8000-0000000000d2", kind: "Scheduled", computerName: DESKTOP_2.computerName, startedBy: DESKTOP_2.account.name, waitsFor: null, url: "https://mentat.business/dashboard/inbox?item=1" } as const
const HEARTBEAT = { name: "Heartbeat", schedule: "0 8,16 * * *" }
const LINKER = { name: "Nightly linker", schedule: "0 1 * * *" }
const DISTILLER = { name: "Nightly distiller" }
/** Some have the name of a product, as a member's own do. */
const FUSEKI_PROJECTS = ["Benevox", "Fuseki", "Mentat", "Website", "Workbench"]

/**
 * The same fakes as the e2e tests, with a member who is signed in everywhere and has something to look at: projects,
 * records and routines in every product, and Claude Code and Codex installed and signed in. Nothing reaches the network.
 */
export async function startWorld(within: string): Promise<DevWorld> {
  const computer = await Computer.create("member", within)
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true, email: "member@example.test" })
  await computer.install("codex", { version: CODEX_VERSION, signedIn: true, email: "member@example.test" })
  const realms = { mentat: new ProductRealm("mentat"), fuseki: new ProductRealm("fuseki"), benevox: new ProductRealm("benevox") }
  for (const realm of Object.values(realms)) realm.member = "member"
  realms.mentat.projects = [{ id: MENTAT_PROJECT, name: "Workbench", records: ["Freelance designers", "Small agencies", "Solo founders"] }]
  const since = new Date(Date.now() - 20 * 60_000).toISOString()
  realms.mentat.routines = [
    { ...RUNS, ...HEARTBEAT, project: "Benevox", last: RAN },
    { ...RUNS, ...DISTILLER, project: "Benevox", last: { ...RAN, state: "Failed", reason: "The agent ended without a report. What it saved stays." } },
    { ...RUNS, ...LINKER, project: "Benevox", current: { ...NOW, state: "Running", sinceUtc: since }, last: RAN },
    { ...RUNS, ...HEARTBEAT, project: "Mentat", current: { ...NOW, state: "WaitingForYou", sinceUtc: since }, last: RAN },
    { ...RUNS, ...DISTILLER, project: "Mentat", last: RAN },
    { ...NIGHTLY, ...LINKER, project: "Mentat", isEnabled: true, last: { ...RAN, state: "Missed", reason: "Computer was not available", url: null } },
    ...[HEARTBEAT, DISTILLER, LINKER].map(routine => ({ ...NIGHTLY, ...routine, project: "Youtube" })),
    { ...NIGHTLY, project: "All projects", onProjects: ["Benevox", "Mentat"], name: "Environment Scanner", schedule: "0 6 * * *", paidServices: ["Treg"] },
  ]
  realms.mentat.isAdministrator = true
  realms.mentat.adminRoutines = [{ name: "World scanner", schedule: "0 6 * * *", timeZone: "Europe/Bucharest", isEnabled: false, last: { ...RAN, url: "https://mentat.business/dashboard/platform/opportunity-scanner/scans" } }]
  realms.fuseki.projects = [{ id: "KWB", name: "Workbench", records: ["Dev mode with hot reload", "Fake world for fast looking"] }]
  for (const [code, title] of [["KWB-1", "The nightly payroll export to the bank times out"], ["KWB-2", "Approve the new canteen menu for spring"], ["KWB-3", "Dev mode with hot reload"]] as const) {
    realms.fuseki.records.set(code, { title })
  }
  realms.fuseki.routines = FUSEKI_PROJECTS.flatMap(project => [
    { ...(project === "Workbench" ? RUNS : NIGHTLY), project, name: "Weekly distiller", schedule: "0 2 * * 1", timeZone: "UTC" },
    { ...NIGHTLY, project, name: "Weekly linker", schedule: "0 1 * * 1", timeZone: "UTC" },
  ])
  realms.benevox.projects = [{ id: "builders", name: "Builders", records: ["From first build to first customer"] }]
  realms.benevox.routines = [DISTILLER, LINKER].map(routine => ({ ...NIGHTLY, ...routine, project: "Builders", timeZone: "UTC" }))
  realms.benevox.page = "<h1>Videos</h1><p>From first build to first customer</p>"
  const server = await RealmServer.start(Object.values(realms))
  const publishers = join(computer.temp, "publishers.json")
  const routes = await recordedPublishers()
  await writeFile(publishers, JSON.stringify(Object.fromEntries(Object.entries(routes).map(([url, bytes]) => [url, bytes.toString("base64")]))))
  return {
    computer,
    realms,
    link: {
      server: server.address,
      sites: Object.entries(realms).map(([id, realm]) => ({ partition: `persist:${id}`, landing: realm.product.landing })),
      tools: ["product-tools", "product-lists"],
      publishers,
    },
    stop: async () => {
      server.stop()
      await computer.dispose()
    },
  }
}
