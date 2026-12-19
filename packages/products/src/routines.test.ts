import { expect, test } from "vitest"

import { readFusekiRoutines } from "./fuseki/routines.ts"
import { readMentatRoutines } from "./mentat/routines.ts"

const ID = "00000000-0000-4000-8000-000000000001"
const ROUTINE = { name: "Nightly", schedule: "0 2 * * *", timeZone: "UTC", isEnabled: true }

// What the live servers answer over the newest version of the protocol. The older one is in tests/contracts.
test.each([
  ["mentat", readMentatRoutines, {
    list_portfolios: { items: [{ id: ID, name: "All" }], totalCount: 1 },
    list_projects: { items: [{ id: ID, name: "Shop" }], totalCount: 1 },
    list_routines: [{ ...ROUTINE, id: ID, projectName: "Shop" }],
  }],
  ["fuseki", readFusekiRoutines, {
    list_projects: [{ key: "SHOP", name: "Shop", archivedAtUtc: null }],
    list_routines: [{ ...ROUTINE, routineId: ID, instructions: "Do it" }],
  }],
] as const)("%s: a list that isn't wrapped is read too", async (_product, read, answers) => {
  const call = (name: string) => Promise.resolve((answers as Readonly<Record<string, unknown>>)[name])
  expect(await read(call)).toEqual([{ ...ROUTINE, id: ID, project: "Shop" }])
})
