import { EventEmitter } from "node:events"

import type { WebContents } from "electron"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { ProjectPages } from "./project-pages.ts"

const SITE = "https://benevox.dev/dashboard/editor"
const PROJECT = "one"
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
  pages = new ProjectPages(projectId => `${SITE}/projects/${projectId}`, () => isAgent)
  pages.attach(view as unknown as WebContents)
})
afterEach(() => vi.useRealTimers())

test("a project that the member left counts as left, and one that an agent led them away from doesn't", () => {
  const sinceMs = Date.now()
  const project = `${SITE}/projects/${PROJECT}?element=two`
  go(project, "agent")
  expect([pages.isOpen(PROJECT), pages.wasLeftSince(PROJECT, sinceMs)]).toEqual([true, false])
  go(SITE, "member")
  expect([pages.isOpen(PROJECT), pages.wasLeftSince(PROJECT, sinceMs), pages.wasLeftSince(PROJECT, Date.now() + 1)]).toEqual([false, true, false])
  // They came back meanwhile, and asked the agent for another page.
  go(project, "member")
  go(`${SITE}/method`, "agent")
  expect(pages.wasLeftSince(PROJECT, sinceMs)).toBe(false)
  go(SITE, "member")
  expect(pages.wasLeftSince(PROJECT, sinceMs)).toBe(false)
})

test.each([
  [`${SITE}/projects/${PROJECT}/?element=two`, "Project"],
  [`${SITE}/projects/other`, "Product"],
  ["https://fuseki.dev/projects/one", "Elsewhere"],
  ["no address", "Elsewhere"],
])("%s leads to: %s", (to, place) => {
  expect(pages.leadsTo(to, PROJECT)).toBe(place)
})
