import type { ProductReads } from "../reads.ts"
import { readFusekiProjects } from "./projects.ts"
import { projectOfCode } from "./reference-code.ts"

export const fusekiReads: ProductReads = {
  projects: readFusekiProjects,
  projectField: "projectKey",
  projectOf: ({ referenceCode }) => typeof referenceCode === "string" ? projectOfCode(referenceCode) : undefined,
}
