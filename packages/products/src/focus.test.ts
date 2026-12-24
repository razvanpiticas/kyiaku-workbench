import { expect, test } from "vitest"

import { PRODUCTS, recordPage, type SavedRecord } from "./index.ts"

const ENTRY = "8d1f0b1e-0000-4000-8000-00000000000a"
const PROJECT = "11111111-1111-4111-8111-111111111111"
const SEGMENT = `https://mentat.business/dashboard/business-intelligence/entries/${ENTRY}`
const VIDEO = `https://benevox.dev/dashboard/studio/videos/${ENTRY}`

function product(id: string) {
  const found = PRODUCTS.find(candidate => candidate.id === id)
  if (!found) throw new Error(id)
  return found
}
const at = (address: string) => {
  const { product: found, ...record } = recordPage(PRODUCTS, address) ?? {}
  return found && { product: found.id, ...record }
}

test("a record is found by the exact address of its own page, and everything else in the address is left out", () => {
  expect(at(`${SEGMENT.toUpperCase().replace("HTTPS://MENTAT.BUSINESS/DASHBOARD/BUSINESS-INTELLIGENCE/ENTRIES", "https://mentat.business/dashboard/business-intelligence/entries")}?project=${PROJECT}&next=https://elsewhere.test#x`)).toEqual({
    product: "mentat", entity: ENTRY, webUrl: `${SEGMENT}?project=${PROJECT}`,
    service: `https://gateway.mentat.business/business-intelligence/projects/${PROJECT}/entries/${ENTRY}`,
  })
  expect(at("https://fuseki.dev/dashboard/items/KWB-5?tab=comments")).toEqual({
    product: "fuseki", entity: "KWB-5", webUrl: "https://fuseki.dev/dashboard/items/KWB-5", service: "https://gateway.fuseki.dev/projectmanagement/work-items/KWB-5",
  })
  expect(at(`https://benevox.dev/dashboard/editor/projects/${ENTRY}?x=1`)).toEqual({
    product: "benevox", entity: ENTRY, webUrl: `https://benevox.dev/dashboard/editor/projects/${ENTRY}`, service: `https://gateway.benevox.dev/studio/edit-projects/${ENTRY}`, missing: "This project is missing.",
  })
  expect(at(VIDEO)).toEqual({ product: "benevox", entity: ENTRY, webUrl: VIDEO, service: `https://gateway.benevox.dev/studio/videos/${ENTRY}` })
})

test("an entry's address without a project is looked for in the project that the member chose last", () => {
  const { service, ...record } = at(SEGMENT) ?? {}
  expect(record).toEqual({ product: "mentat", entity: ENTRY, webUrl: SEGMENT })
  if (typeof service !== "object") throw new Error("The project has to be asked for")
  expect(service.choice).toBe("https://gateway.mentat.business/business-intelligence/me/selection")
  expect(service.within({ projectId: PROJECT, projectName: "Workbench" })).toEqual({
    webUrl: `${SEGMENT}?project=${PROJECT}`, service: `https://gateway.mentat.business/business-intelligence/projects/${PROJECT}/entries/${ENTRY}`,
  })
  expect(service.within({ projectId: null })).toBeUndefined()
  expect(() => service.within({ project: PROJECT })).toThrow()
})

test.each([
  "https://fuseki.dev.elsewhere.test/dashboard/items/KWB-5", "http://fuseki.dev/dashboard/items/KWB-5", "https://fuseki.dev:8443/dashboard/items/KWB-5",
  "https://someone@fuseki.dev/dashboard/items/KWB-5", "https://fuseki.dev/dashboard/items/KWB-5/edit", "https://fuseki.dev/dashboard/items/kwb-5",
  "https://fuseki.dev/dashboard/items/KWB-5%2F..%2Fx", "https://fuseki.dev//dashboard/items/KWB-5", "https://fuseki.dev/dashboard/items", "https://fuseki.dev/api/auth/session",
  `${SEGMENT}?project=${PROJECT}&project=${PROJECT}`, `${SEGMENT}?project=`, `${SEGMENT}/`, "https://mentat.business/dashboard/business-intelligence/entries/1",
  `https://mentat.business/dashboard/studio/videos/${ENTRY}`, `${VIDEO.slice(0, -1)}`, "javascript:alert(1)", "KWB-5",
])("%s is no record", address => {
  expect(at(address)).toBeUndefined()
})

const saved = (id: string, tool: string, request: object, answer: unknown): SavedRecord | undefined =>
  product(id).focus.saved?.({ tool, request: request as Record<string, unknown>, answer })

test.each([
  ["mentat", "add_entry"], ["mentat", "update_entry"], ["fuseki", "create_work_item"], ["fuseki", "update_work_item"], ["fuseki", "add_comment"],
  ["fuseki", "transition_work_item"], ["fuseki", "move_work_item"],
])("%s: %s leaves a record with a name in the console", (id, tool) => {
  const answer = {
    mentat: { id: ENTRY, title: "Same title", webUrl: `${SEGMENT}?project=${PROJECT}` },
    fuseki: tool === "add_comment" ? { commentId: ENTRY } : { body: { referenceCode: "KWB-7", title: "Same title" }, version: 7 },
  }[id]
  expect(saved(id, tool, { referenceCode: "KWB-7" }, answer)?.verb).toEqual(expect.any(String))
})

test("a delete leaves nothing to show", () => {
  expect(saved("mentat", "delete_entry", { entryId: ENTRY }, { canvasVersion: 4 })).toBeUndefined()
  expect(saved("fuseki", "delete_work_item", { referenceCode: "KWB-7" }, { body: { referenceCode: "KWB-7", title: "Gone" }, version: 4 })).toBeUndefined()
})

test("what was sent is named in plain words, without ids and what was left empty", () => {
  expect(saved("fuseki", "update_work_item", { referenceCode: "KWB-7", expectedVersion: 3, title: "New", descriptionMarkdown: "Text", dueDate: null }, { body: { referenceCode: "KWB-7", title: "New" }, version: 4 }))
    .toEqual({ webUrl: "https://fuseki.dev/dashboard/items/KWB-7", title: "New", verb: "Updated", fields: ["title", "description"] })
  expect(saved("mentat", "update_entry", { projectId: PROJECT, entryId: ENTRY, body: "Text", status: "Hypothesis" }, { id: ENTRY, title: "Founders", webUrl: `${SEGMENT}?project=${PROJECT}` }))
    .toMatchObject({ title: "Founders", fields: ["text", "status"] })
})

test("an answer that doesn't name its record is never turned into one", () => {
  expect(saved("fuseki", "create_work_item", {}, { body: { title: "No code" } })).toBeUndefined()
  expect(saved("fuseki", "add_comment", { referenceCode: "nowhere" }, { commentId: ENTRY })).toBeUndefined()
  expect(saved("fuseki", "delete_work_item", {}, { body: { referenceCode: "KWB-7", title: "Gone" } })).toBeUndefined()
  // The address is about another entry than the answer.
  expect(saved("mentat", "add_entry", {}, { id: PROJECT, title: "Founders", webUrl: SEGMENT })).toBeUndefined()
  expect(saved("mentat", "add_entry", {}, { id: ENTRY, title: "Founders", webUrl: "https://elsewhere.test/" })).toBeUndefined()
})

test("a Mentat entry is named by the code the product gave it, since its address holds only an id", () => {
  const answer = { id: ENTRY, referenceCode: "CH.NOTES-36", title: "Founders", webUrl: `${SEGMENT}?project=${PROJECT}` }
  expect(saved("mentat", "add_entry", { projectId: PROJECT }, answer)).toMatchObject({ code: "CH.NOTES-36" })
  expect(saved("mentat", "update_entry", { projectId: PROJECT }, { ...answer, referenceCode: undefined })).not.toHaveProperty("code")
  expect(product("mentat").focus.codeOf?.({ referenceCode: "CS-2", title: "Founders" })).toBe("CS-2")
  expect(product("mentat").focus.codeOf?.({ title: "Founders" })).toBeUndefined()
})
