import { randomUUID } from "node:crypto"

/** No real plugin writes under these names, so nothing of the member's is ever touched. */
export const TEST_PRODUCT = { id: "test-product", pluginEntry: { marker: "workbench-test-product", task: "Workbench Test Product", folder: "Workbench Test Product" } } as const

/** The routine that moves, and another one whose entry has to stay. */
export const routines = () => ({ moved: randomUUID(), other: randomUUID() })
