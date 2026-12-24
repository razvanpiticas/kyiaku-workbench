import { z } from "zod"

import type { RecordFocus } from "../focus.ts"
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
/** A video is called by its title, a project by its name. */
const titleSchema = z.union([z.object({ displayTitle: z.string().min(1) }).transform(({ displayTitle }) => displayTitle), z.object({ name: z.string().min(1) }).transform(({ name }) => name)])

/** The organisation's own videos and the projects of its video editor. The page of a project shows by itself what an agent changes, so nothing is ever saved here. */
export function benevoxFocusAt({ site, gateway }: Pick<BenevoxAddresses, "site" | "gateway">): RecordFocus {
  return {
    recordAt({ pathname }) {
      const project = id.safeParse(PROJECT.exec(pathname)?.[1])
      if (project.success) return { entity: project.data, webUrl: `${site}${PROJECT_ROUTE}${project.data}`, service: `${gateway}/studio/edit-projects/${project.data}`, missing: "This project is missing." }
      const entity = id.safeParse(VIDEO.exec(pathname)?.[1])
      if (!entity.success) return undefined
      return { entity: entity.data, webUrl: `${site}/dashboard/studio/videos/${entity.data}`, service: `${gateway}/studio/videos/${entity.data}` }
    },
    missingStatus: 404,
    titleOf: answer => titleSchema.safeParse(answer).data,
    missing: "This draft is missing.",
  }
}
