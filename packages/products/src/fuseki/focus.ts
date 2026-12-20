import { z } from "zod"

import { namedFields, type RecordFocus } from "../focus.ts"

const ORIGIN = "https://fuseki.dev"
const SERVICE = "https://gateway.fuseki.dev/projectmanagement"
const ITEM = /^\/dashboard\/items\/([A-Z][A-Z0-9]*-\d+)$/

const titled = z.object({ title: z.string().min(1) })
const code = z.string().regex(/^[A-Z][A-Z0-9]*-\d+$/)
const itemSchema = z.object({ body: titled.extend({ referenceCode: code }) })
/** A comment's answer names only the comment, so the item comes from the request. */
const commentSchema = z.object({ commentId: z.uuid() })

const COMMENT = "add_comment"
const VERBS: Readonly<Partial<Record<string, string>>> = {
  create_work_item: "Created",
  update_work_item: "Updated",
  [COMMENT]: "Commented on",
  transition_work_item: "Moved",
  move_work_item: "Reordered",
}
const FIELDS = {
  title: "title", descriptionMarkdown: "description", acceptanceCriteriaMarkdown: "acceptance criteria",
  technicalSolutionMarkdown: "technical solution", itemTypeName: "type", labelNames: "labels", priority: "priority",
  severity: "severity", estimate: "estimate", businessValue: "business value", startDate: "start date", dueDate: "due date",
  assigneeAccountId: "assignee", teamId: "team", workflowStateName: "state",
}

const pageOf = (entity: string) => `${ORIGIN}/dashboard/items/${entity}`

export const fusekiFocus: RecordFocus = {
  recordAt({ pathname }) {
    const entity = ITEM.exec(pathname)?.[1]
    return entity === undefined ? undefined : { entity, webUrl: pageOf(entity), service: `${SERVICE}/work-items/${entity}` }
  },
  // Fuseki answers a missing item like one that breaks a rule, and a hidden one like a missing one.
  missingStatus: 409,
  titleOf: answer => titled.safeParse(answer).data?.title,
  missing: "This item is missing.",
  readable: true,
  saved({ tool, request, answer }) {
    const verb = VERBS[tool]
    if (verb === undefined) return undefined
    if (tool === COMMENT) {
      const entity = code.safeParse(request["referenceCode"])
      if (!entity.success || !commentSchema.safeParse(answer).success) return undefined
      return { webUrl: pageOf(entity.data), title: entity.data, verb, fields: [] }
    }
    const item = itemSchema.safeParse(answer)
    if (!item.success) return undefined
    const { referenceCode, title } = item.data.body
    return { webUrl: pageOf(referenceCode), title, verb, fields: namedFields(request, FIELDS) }
  },
}
