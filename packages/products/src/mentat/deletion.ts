import { z } from "zod"

import type { Deletion, DeletionTarget } from "../deletion.ts"
import { ToolRefusal, unlessMissing, type CallTool } from "../tools.ts"

const VERSION = "canvasVersion"

const entrySchema = z.object({ title: z.string(), referenceCode: z.string(), updatedAtUtc: z.iso.datetime({ offset: true }), [VERSION]: z.int() })
const startedSchema = z.object({ run: z.object({ run: z.object({ id: z.uuid() }) }) })
const deletedSchema = z.object({ [VERSION]: z.int() })
const historySchema = z.object({ items: z.array(z.object({ kind: z.string(), runId: z.uuid().nullish() })) })

/** A canvas entry, customer segments included. Mentat counts one revision for the whole canvas and compares it itself. */
export const mentatDeletion: Deletion = {
  tool: "delete_entry",
  description: "Asks the member to delete a canvas entry for good, together with the hypotheses, contradictions and risks about it, experiments that are left testing nothing, its connections and its files. Answers once the member decided in the Workbench console. An entry that was once true is better changed than deleted.",
  consequence: "This can’t be undone. Its hypotheses, contradictions, risks, connections and files go with it, and experiments left testing nothing.",
  request: z.strictObject({
    projectId: z.uuid().describe("The project, as list_projects answered it."),
    entryId: z.uuid().describe("The entry to delete."),
    [VERSION]: z.int().min(0).describe("The canvas version you last read."),
  }).transform(({ projectId, entryId, canvasVersion }) => ({ project: projectId, record: entryId, read: String(canvasVersion) })),
  siteRequest: "DELETE gateway.mentat.business/business-intelligence/projects/*/entries/*",
  versionField: VERSION,
  targetOf: ([project, record]) => isId(project) && isId(record) ? { project, record } : undefined,
  async read(call, target) {
    const entry = await unlessMissing(call("get_entry", { request: idsOf(target) }))
    if (entry === undefined) return undefined
    const { title, referenceCode, updatedAtUtc, canvasVersion } = entrySchema.parse(entry)
    return { title, code: referenceCode, revision: String(canvasVersion), counted: canvasVersion, changedAtUtc: updatedAtUtc }
  },
  async begin(call, { project }) {
    return startedSchema.parse(await call("start_run", { request: { projectId: project } })).run.run.id
  },
  async remove(call, target, { counted }, key) {
    deletedSchema.parse(await call("delete_entry", { request: { ...idsOf(target), [VERSION]: counted, runId: key } }))
  },
  async conclude(call, target, key) {
    const before = await isDeletedBy(call, target, key)
    try {
      await call("end_run", { request: { projectId: target.project, runId: key, ...(before
        ? { outcome: "Completed", summary: "Deleted one canvas entry after the member approved it in Workbench." }
        : { outcome: "Failed", reason: "The delete that the member approved in Workbench wasn't carried out." }) } })
    } catch (error) {
      // An earlier try may have ended the run without hearing so. Mentat takes nothing under an ended run either way.
      if (!(error instanceof ToolRefusal) || error.code !== "CONFLICT") throw error
    }
    return before || isDeletedBy(call, target, key)
  },
}

/** The history outlives the entry, and every line names the run it was written in. */
async function isDeletedBy(call: CallTool, { project, record }: DeletionTarget, run: string): Promise<boolean> {
  const history = historySchema.parse(await call("get_history", { request: { projectId: project, table: "BlockEntries", entityId: record } }))
  return history.items.some(({ kind, runId }) => kind === "Deleted" && runId?.toLowerCase() === run.toLowerCase())
}

function idsOf({ project, record }: DeletionTarget) {
  return { projectId: project, entryId: record }
}

function isId(id: string | undefined): id is string {
  return z.uuid().safeParse(id).success
}
