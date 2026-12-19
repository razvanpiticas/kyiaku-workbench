import { expect, test } from "vitest"

import { deletionIn } from "./deletion.ts"
import { PRODUCTS } from "./index.ts"

const PROJECT = "11111111-1111-4111-8111-111111111111"
const ENTRY = "22222222-2222-4222-8222-222222222222"
const MENTAT = "gateway.mentat.business/business-intelligence"
const FUSEKI = "gateway.fuseki.dev/projectmanagement"

function target(id: string, request: string) {
  const product = PRODUCTS.find(candidate => candidate.id === id)
  if (!product) throw new Error(id)
  const [method = "", address = ""] = request.split(" ")
  return deletionIn(product, { method, url: address.includes("://") ? address : `https://${address}` })
}

test("the site's own delete names the one record that the member will see", () => {
  expect(target("mentat", `DELETE ${MENTAT}/projects/${PROJECT}/entries/${ENTRY}`)).toEqual({ project: PROJECT, record: ENTRY })
  expect(target("fuseki", `DELETE ${FUSEKI}/work-items/KWB-5`)).toEqual({ project: "KWB", record: "KWB-5" })
})

test.each([
  ["mentat", `DELETE ${MENTAT}/projects/${PROJECT}`],
  ["mentat", `DELETE ${MENTAT}/projects/${PROJECT}/entries/${ENTRY}/attachments/1`],
  ["mentat", `DELETE ${MENTAT}/projects/${PROJECT}/hypotheses/${ENTRY}`],
  ["mentat", `DELETE ${MENTAT}/projects/1/entries/2`],
  ["mentat", `POST ${MENTAT}/projects/${PROJECT}/entries/${ENTRY}`],
  ["fuseki", `DELETE ${FUSEKI}/work-items/kwb`],
  ["fuseki", `DELETE ${FUSEKI}/work-items/KWB-5/comments`],
  ["fuseki", `DELETE ${FUSEKI}/work-items/KWB-5%2F..`],
  ["fuseki", `DELETE http://${FUSEKI}/work-items/KWB-5`],
  ["fuseki", "DELETE gateway.fuseki.dev.example.test/projectmanagement/work-items/KWB-5"],
  ["benevox", "DELETE gateway.benevox.dev/studio/videos/1"],
])("%s: %s asks nobody", (id, request) => {
  expect(target(id, request)).toBeUndefined()
})
