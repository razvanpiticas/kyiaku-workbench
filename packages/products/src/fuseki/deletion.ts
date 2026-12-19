import { z } from "zod"

import type { Deletion, DeletionTarget } from "../deletion.ts"
import { ToolRefusal, unlessMissing, type CallTool } from "../tools.ts"
import { projectOfCode } from "./reference-code.ts"

const itemSchema = z.object({
  version: z.int(),
  workItem: z.object({
    title: z.string(), referenceCode: z.string(), updatedAtUtc: z.iso.datetime({ offset: true }),
    deletedAtUtc: z.iso.datetime({ offset: true }).nullish(),
  }),
})
const startedSchema = z.object({ changeSetId: z.uuid() })
const deletedSchema = z.object({ body: z.object({ deletedAtUtc: z.iso.datetime({ offset: true }) }) })
const changesSchema = z.object({ written: z.object({ changedReferenceCodes: z.array(z.string()) }) })

/** A work item. Fuseki compares no revision on a delete, so the read right before it is the only check. */
export const fusekiDeletion: Deletion = {
  tool: "delete_work_item",
  description: "Asks the member to delete a work item. Answers once the member decided in the Workbench console. A person can restore a deleted item in Fuseki.",
  consequence: "It can be restored in Fuseki.",
  request: z.strictObject({
    referenceCode: z.string().describe("The work item to delete, by its reference code, such as FUS-142."),
  }).transform(({ referenceCode }, context) => {
    const target = targetOf(referenceCode)
    if (target) return target
    context.addIssue({ code: "custom", path: ["referenceCode"], message: "Not a reference code" })
    return z.NEVER
  }),
  siteRequest: "DELETE gateway.fuseki.dev/projectmanagement/work-items/*",
  targetOf: ([code = ""]) => targetOf(code),
  async read(call, { record }) {
    const item = await unlessMissing(call("get_work_item", { request: { referenceCode: record } }))
    if (item === undefined) return undefined
    const { version, workItem: { title, referenceCode, updatedAtUtc, deletedAtUtc } } = itemSchema.parse(item)
    return deletedAtUtc == null ? { title, code: referenceCode, revision: String(version), changedAtUtc: updatedAtUtc } : undefined
  },
  async begin(call, { project, record }, name) {
    // The same summary would open the same change set again, so the name of the approval is in it.
    const request = { projectKey: project, summary: `Delete ${record} after the member approved it in Workbench (${name})` }
    return startedSchema.parse(await call("start_change_set", { request })).changeSetId
  },
  async remove(call, { record }, _approved, key) {
    deletedSchema.parse(await call("delete_work_item", { request: { referenceCode: record, changeSetId: key } }))
  },
  async conclude(call, target, key) {
    const before = await isDeletedBy(call, target, key)
    try {
      await call("complete_change_set", { request: { changeSetId: key, ...(before
        ? { outcome: "Completed" }
        : { outcome: "Failed", reason: "The delete that the member approved in Workbench wasn't carried out." }) } })
    } catch (error) {
      // An earlier try may have ended the change set without hearing so. Fuseki takes nothing under an ended one either way.
      if (!(error instanceof ToolRefusal) || error.code !== "CONFLICT") throw error
    }
    return before || isDeletedBy(call, target, key)
  },
}

/** Nothing but the approved delete is ever written in this change set. */
async function isDeletedBy(call: CallTool, { record }: DeletionTarget, changeSetId: string): Promise<boolean> {
  return changesSchema.parse(await call("get_change_set", { request: { changeSetId } })).written.changedReferenceCodes.includes(record)
}

function targetOf(code: string): DeletionTarget | undefined {
  const project = projectOfCode(code)
  return project === undefined ? undefined : { project, record: code }
}
