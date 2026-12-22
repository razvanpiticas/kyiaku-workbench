import type { ProductReads } from "../reads.ts"
import { readMentatProjects } from "./projects.ts"

export const mentatReads: ProductReads = {
  projects: readMentatProjects,
  projectField: "projectId",
  ignoresProject: ["get_history"],
}
