import { z } from "zod"

import { namedFields, type RecordFocus } from "../focus.ts"

const ORIGIN = "https://mentat.business"
const SERVICE = "https://gateway.mentat.business/business-intelligence"
const ENTRY = /^\/dashboard\/business-intelligence\/entries\/([0-9a-f-]{36})$/i
const PROJECT = "project"
/** The console shows a code up to this length. */
const MAX_CODE = 40

const id = z.uuid().transform(value => value.toLowerCase())
const titled = z.object({ title: z.string().min(1) })
/** Unique in its canvas and never used again, such as CH.NOTES-36. Members call an entry by it. */
const coded = z.object({ referenceCode: z.string().min(1).max(MAX_CODE) })
const choiceSchema = z.object({ projectId: id.nullable() })
const answerSchema = titled.extend({ id, webUrl: z.url() })

const VERBS: Readonly<Partial<Record<string, string>>> = { add_entry: "Created", update_entry: "Updated" }
const FIELDS = { title: "title", body: "text", fields: "details", attributes: "attributes", citations: "evidence", status: "status" }

/** Every canvas entry, customer segments included. */
export const mentatFocus: RecordFocus = {
  recordAt(url) {
    const entity = id.safeParse(ENTRY.exec(url.pathname)?.[1])
    if (!entity.success) return undefined
    const page = `${ORIGIN}/dashboard/business-intelligence/entries/${entity.data}`
    const within = (project: string) => ({ webUrl: `${page}?${PROJECT}=${project}`, service: `${SERVICE}/projects/${project}/entries/${entity.data}` })
    // The site takes the project out of the address once the page is open.
    const projects = url.searchParams.getAll(PROJECT)
    if (projects.length === 0) {
      const chosen = (choice: unknown) => {
        const { projectId } = choiceSchema.parse(choice)
        return projectId === null ? undefined : within(projectId)
      }
      return { entity: entity.data, webUrl: page, service: { choice: `${SERVICE}/me/selection`, within: chosen } }
    }
    const [project] = projects.map(value => id.safeParse(value))
    if (projects.length > 1 || !project?.success) return undefined
    return { entity: entity.data, ...within(project.data) }
  },
  missingStatus: 404,
  titleOf: answer => titled.safeParse(answer).data?.title,
  codeOf: answer => coded.safeParse(answer).data?.referenceCode,
  missing: "This entry is missing.",
  saved({ tool, request, answer }) {
    const verb = VERBS[tool]
    const entry = answerSchema.safeParse(answer)
    if (verb === undefined || !entry.success) return undefined
    const { webUrl, title } = entry.data
    // The address has to be about the entry that the answer names.
    if (mentatFocus.recordAt(new URL(webUrl))?.entity !== entry.data.id) return undefined
    const code = mentatFocus.codeOf?.(answer)
    return { webUrl, title, ...(code !== undefined && { code }), verb, fields: namedFields(request, FIELDS) }
  },
}
