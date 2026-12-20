import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { expect, test } from "@playwright/test"
import { currentChannel } from "@workbench/packaging/channel"
import { currentLayout } from "@workbench/packaging/install"

import { row } from "../e2e/workbench.ts"
import { ReleaseHost } from "../fixtures/release-host.ts"
import { notice, openProgram } from "./opened.ts"

const PROGRAM = "/opt/Workbench Test/workbench-test"
const env = Object.fromEntries(Object.entries(process.env).flatMap(([name, value]) => value === undefined ? [] : [[name, value]]))

test.skip(process.platform !== "linux", "Runs in tests/native/linux/Dockerfile")

let host: ReleaseHost
test.beforeEach(async () => { host = await ReleaseHost.start() })
test.afterEach(() => host.stop())

test("#37 an update waits for the next start @waiting", async () => {
  host.publish("0.2.0")
  const { window, leave } = await openProgram(PROGRAM, host.switches, env)
  await expect(notice(window)).toContainText("0.2.0 is ready", { timeout: 120_000 })
  await leave()
  expect(await record()).toEqual({ schema: 1, next: "0.2.0" })
})

// run.sh installs the newer package in between, because only root can.
test("#37 a newer package installed by hand runs instead of the older update that waits @overtaken", async () => {
  expect(await record()).toEqual({ schema: 1, next: "0.2.0" })
  host.publish("0.7.0")
  const { window, leave } = await openProgram(PROGRAM, host.switches, env)
  const later = window.getByRole("button", { name: "Set up later" })
  const settings = window.getByRole("button", { name: "Settings" })
  await later.or(settings).waitFor()
  if (await later.isVisible()) await later.click()
  await settings.click()
  await expect(row(window, "workbench")).toContainText("0.7.0Up to date", { timeout: 30_000 })
  await leave()
  expect(await record()).toEqual({ schema: 1 })
})

async function record(): Promise<unknown> {
  return JSON.parse(await readFile(join(currentLayout(currentChannel).versions(PROGRAM), "bundles.json"), "utf8"))
}
