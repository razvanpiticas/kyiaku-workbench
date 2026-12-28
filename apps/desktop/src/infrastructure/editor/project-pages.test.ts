import { EventEmitter } from "node:events"

import type { WebContents } from "electron"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { ProjectPages } from "./project-pages.ts"

const SITE = "https://benevox.dev/dashboard/editor"
const PROJECT = "one"
const VIDEO = { projectId: PROJECT }
const ANY = { page: "Any" } as const
let address: string
let isAgent: boolean
let view: EventEmitter
let pages: ProjectPages

const go = (to: string, by: "agent" | "member") => {
  vi.advanceTimersByTime(1000)
  address = to
  isAgent = by === "agent"
  view.emit("did-navigate-in-page", {}, to, true)
}

beforeEach(() => {
  vi.useFakeTimers()
  address = SITE
  view = Object.assign(new EventEmitter(), { getURL: () => address })
  pages = new ProjectPages({ projectPage: projectId => `${SITE}/projects/${projectId}`, isPage: ({ pathname }) => pathname.startsWith("/dashboard") }, () => isAgent)
  pages.attach(view as unknown as WebContents)
})
afterEach(() => vi.useRealTimers())

test("a project that the member left counts as left, and one that an agent led them away from doesn't", () => {
  const sinceMs = Date.now()
  const project = `${SITE}/projects/${PROJECT}?element=two`
  go(project, "agent")
  expect([pages.isOpen(VIDEO), pages.wasLeftSince(VIDEO, sinceMs)]).toEqual([true, false])
  go(SITE, "member")
  expect([pages.isOpen(VIDEO), pages.wasLeftSince(VIDEO, sinceMs), pages.wasLeftSince(VIDEO, Date.now() + 1)]).toEqual([false, true, false])
  // They came back meanwhile, and asked the agent for another page.
  go(project, "member")
  go(`${SITE}/method`, "agent")
  expect(pages.wasLeftSince(VIDEO, sinceMs)).toBe(false)
  go(SITE, "member")
  expect(pages.wasLeftSince(VIDEO, sinceMs)).toBe(false)
})

test("any page that a member works on will do for what belongs to no project, and the last one that they left counts as left", async () => {
  const sinceMs = Date.now()
  go("https://benevox.dev/login", "member")
  expect(pages.isOpen(ANY)).toBe(false)
  const opened = pages.opened(ANY, new AbortController().signal)
  go(`${SITE}/looks`, "member")
  expect([await opened, pages.isOpen(ANY), pages.isOpen(VIDEO)]).toEqual([true, true, false])
  go(`${SITE}/projects/${PROJECT}`, "member")
  expect([pages.isOpen(ANY), pages.wasLeftSince(ANY, Date.now())]).toEqual([true, false])
  go("https://benevox.dev/", "member")
  expect([pages.isOpen(ANY), pages.wasLeftSince(ANY, sinceMs)]).toEqual([false, true])
})

test.each([
  [`${SITE}/projects/${PROJECT}/?element=two`, "Project"],
  [`${SITE}/projects/other`, "Product"],
  ["https://fuseki.dev/projects/one", "Elsewhere"],
  ["no address", "Elsewhere"],
])("%s leads to: %s", (to, place) => {
  expect(pages.leadsTo(to, PROJECT)).toBe(place)
})
