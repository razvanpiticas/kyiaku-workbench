import { join } from "node:path"

import { ESLint } from "eslint"
import { beforeAll, expect, test } from "vitest"

const RULE = "workbench/boundaries"
const eslint = new ESLint({ cwd: import.meta.dirname })

async function refused(file: string, code: string): Promise<boolean> {
  const [result] = await eslint.lintText(`${code}\n`, { filePath: join(import.meta.dirname, file) })
  const messages = result?.messages ?? []
  expect(messages.filter(({ fatal }) => fatal)).toEqual([])
  return messages.some(({ ruleId }) => ruleId === RULE)
}

// The first file also loads ESLint and TypeScript, which takes long on a busy computer.
beforeAll(() => refused("apps/desktop/src/domain/x.ts", ""), 60_000)

const all = (specifier: string) => `export * from "${specifier}"`

test.each([
  ["apps/desktop/src/domain/x.ts", all("./setup.ts")],
  ["apps/desktop/src/domain/x.ts", all("./deeper/setup.ts")],
  ["apps/desktop/src/domain/deeper/x.ts", all("../setup.ts")],
  ["apps/desktop/src/domain/x.test.ts", all("vitest")],
  ["apps/desktop/src/application/x.ts", all("../domain/setup.ts")],
  ["apps/desktop/src/application/x.ts", all("@workbench/contracts")],
  ["apps/desktop/src/infrastructure/views/x.ts", all("../../application/setup.ts")],
  ["apps/desktop/src/infrastructure/x.ts", all("@workbench/agents")],
  ["apps/desktop/src/presentation/x.ts", all("electron")],
  ["apps/desktop/src/preload/x.ts", all("electron")],
  ["apps/desktop/src/renderer/x.tsx", all("react")],
  ["apps/desktop/src/renderer/x.tsx", all("./marks/kyiaku.svg")],
  ["apps/desktop/src/bootstrap.ts", all("./infrastructure/settings-store.ts")],
  ["apps/desktop/src/bootstrap.ts", all("@workbench/products")],
  ["apps/desktop/src/bootstrap.ts", all("./composition/session-server.ts")],
  ["apps/desktop/src/composition/x.ts", all("../presentation/bridge.ts")],
  ["apps/helper/src/x.ts", all("node:net")],
  ["packages/agents/src/codex/x.ts", all("../process.ts")],
  ["packages/agents/src/x.ts", all("fs/promises")],
  ["packages/contracts/src/x.ts", all("zod")],
  ["apps/desktop/src/infrastructure/editor/x.test.ts", all("../../../../../tests/fixtures/model.ts")],
])("%s may use %s", async (file, code) => {
  expect(await refused(file, code)).toBe(false)
})

test.each([
  ["apps/desktop/src/domain/x.ts", all("../application/setup.ts")],
  ["apps/desktop/src/domain/x.ts", all("zod")],
  ["apps/desktop/src/domain/x.ts", all("@workbench/contracts")],
  ["apps/desktop/src/domain/x.ts", "import type { App } from \"electron\"\nexport type X = App"],
  ["apps/desktop/src/application/x.ts", all("../infrastructure/settings-store.ts")],
  ["apps/desktop/src/application/x.ts", all("../bootstrap.ts")],
  ["apps/desktop/src/application/x.ts", all("node:fs")],
  ["apps/desktop/src/application/x.ts", all("fs/promises")],
  ["apps/desktop/src/application/x.ts", "export const x = () => import(\"electron\")"],
  ["apps/desktop/src/application/x.ts", "export const x = () => import(`electron`)"],
  ["apps/desktop/src/application/x.ts", "export const x = (name: string) => import(name)"],
  ["apps/desktop/src/application/x.ts", "export type X = import(\"electron\").App"],
  ["apps/desktop/src/application/x.ts", "import x = require(\"electron\")\nexport { x }"],
  ["apps/desktop/src/infrastructure/x.ts", all("../presentation/ipc.ts")],
  ["apps/desktop/src/presentation/x.ts", all("../infrastructure/settings-store.ts")],
  ["apps/desktop/src/presentation/x.ts", all("../domain/setup.ts")],
  ["apps/desktop/src/infrastructure/x.ts", all("../composition/session-server.ts")],
  ["apps/desktop/src/composition/x.ts", all("../bootstrap.ts")],
  ["apps/desktop/src/renderer/x.ts", all("../preload/index.ts")],
  ["apps/desktop/src/renderer/x.ts", all("../preload")],
  ["apps/desktop/src/renderer/x.ts", all("electron/renderer")],
  ["apps/desktop/src/preload/x.ts", all("../renderer/bridge.ts")],
  ["apps/desktop/src/preload/x.ts", all("path")],
  ["apps/desktop/src/bootstrap.ts", all("../../helper/src/bootstrap.ts")],
  ["apps/helper/src/x.ts", all("../../desktop/src/application/setup.ts")],
  ["apps/helper/src/x.ts", all("workbench-desktop")],
  ["apps/helper/src/x.ts", all("../../../tests/fixtures/model.ts")],
  ["apps/helper/src/x.ts", all("@workbench/products")],
  ["packages/agents/src/x.ts", all("../../products/src/index.ts")],
  ["packages/agents/src/x.ts", all("@workbench/products")],
  ["packages/agents/src/x.ts", all("electron")],
  ["packages/contracts/src/x.ts", all("fs")],
  ["packages/products/src/x.ts", all("@workbench/contracts")],
])("%s may not use %s", async (file, code) => {
  expect(await refused(file, code)).toBe(true)
})
