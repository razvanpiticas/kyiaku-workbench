import { z } from "zod"

import type { RecordFocus, SavedRecord } from "../focus.ts"
import type { BenevoxAddresses } from "./descriptor.ts"

const VIDEO = /^\/dashboard\/studio\/videos\/([0-9a-f-]{36})$/i
/** The own page of a project of the video editor, up to its id. */
export const PROJECT_ROUTE = "/dashboard/editor/projects/"
const PROJECT = /^\/dashboard\/editor\/projects\/([0-9a-f-]{36})$/i

/** Whether this is the own page of a project. The page that makes a new one is none. */
export function isProjectPage({ pathname }: URL): boolean {
  return PROJECT.test(pathname)
}

const id = z.uuid().transform(value => value.toLowerCase())
/** What an address names inside a project: a thing that was added to its video, or the part that plays a moment of a recording. */
const INSIDE = {
  element: id,
  part: z.string().regex(/^[0-9a-f-]{36}:(0|[1-9]\d{0,8})$/i).transform(value => value.toLowerCase()),
}
/** A video is called by its title, a project by its name. */
const titleSchema = z.union([z.object({ displayTitle: z.string().min(1) }).transform(({ displayTitle }) => displayTitle), z.object({ name: z.string().min(1) }).transform(({ name }) => name)])

/** What came of one edit of a video. One that changed nothing has no name and no address. */
const editSchema = z.object({ made: z.int().min(0), name: z.string().min(1).nullish(), webUrl: z.url().nullish() })
/** Every edit of a video answers with the version of the film it made, for itself or for several at once. */
const editedSchema = z.union([
  z.object({ filmVersion: z.int(), edits: z.array(editSchema) }).transform(({ edits }) => edits),
  editSchema.extend({ filmVersion: z.int() }).transform(edit => [edit]),
])

/** The things and parts that a project's address names, by the name they stand under. */
function namedInside({ searchParams }: URL): { readonly name: string, readonly entity: string | undefined }[] {
  return Object.entries(INSIDE).flatMap(([name, schema]) => searchParams.getAll(name).map(value => ({ name, entity: schema.safeParse(value).data })))
}

/** What an agent changed in a video. The open project shows it by itself, and one that the member left isn't opened for it. */
function savedEdit(answer: unknown): SavedRecord | undefined {
  const made = editedSchema.safeParse(answer).data?.filter(edit => edit.made > 0)
  const [first] = made ?? []
  if (made === undefined || first?.webUrl == null || first.name == null) return undefined
  const change = { verb: "Changed", fields: [], isQuiet: true } as const
  if (made.length === 1) return { ...change, webUrl: first.webUrl, title: first.name }
  const { origin, pathname } = new URL(first.webUrl)
  return { ...change, webUrl: `${origin}${pathname}`, title: `${made.reduce((sum, edit) => sum + edit.made, 0)} changes` }
}

/** The organisation's own videos, and the projects of its video editor with what is in them. */
export function benevoxFocusAt({ site, gateway }: Pick<BenevoxAddresses, "site" | "gateway">): RecordFocus {
  return {
    recordAt(url) {
      const { pathname } = url
      const project = id.safeParse(PROJECT.exec(pathname)?.[1])
      if (project.success) {
        const page = { entity: project.data, webUrl: `${site}${PROJECT_ROUTE}${project.data}`, service: `${gateway}/studio/edit-projects/${project.data}`, missing: "This project is missing.", isSeenOnItsPageOnly: true } as const
        const [inside, ...others] = namedInside(url)
        if (inside === undefined) return page
        return others.length > 0 || inside.entity === undefined ? undefined : { ...page, entity: inside.entity, webUrl: `${page.webUrl}?${inside.name}=${inside.entity}` }
      }
      const entity = id.safeParse(VIDEO.exec(pathname)?.[1])
      if (!entity.success) return undefined
      return { entity: entity.data, webUrl: `${site}/dashboard/studio/videos/${entity.data}`, service: `${gateway}/studio/videos/${entity.data}` }
    },
    missingStatus: 404,
    titleOf: answer => titleSchema.safeParse(answer).data,
    missing: "This draft is missing.",
    saved: ({ answer }) => savedEdit(answer),
  }
}
