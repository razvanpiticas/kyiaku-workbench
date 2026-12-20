import type { ProductReads } from "../reads.ts"
import { readMentatProjects, readMentatRoutines } from "./routines.ts"

export const mentatReads: ProductReads = {
  projects: readMentatProjects,
  routines: readMentatRoutines,
  projectField: "projectId",
  ignoresProject: ["get_history"],
}
