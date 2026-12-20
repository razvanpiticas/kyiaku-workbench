import type { ProductReads } from "../reads.ts"
import { projectOfCode } from "./reference-code.ts"
import { readFusekiProjects, readFusekiRoutines } from "./routines.ts"

export const fusekiReads: ProductReads = {
  projects: readFusekiProjects,
  routines: readFusekiRoutines,
  projectField: "projectKey",
  projectOf: ({ referenceCode }) => typeof referenceCode === "string" ? projectOfCode(referenceCode) : undefined,
}
