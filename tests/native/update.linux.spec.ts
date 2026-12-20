import { homedir } from "node:os"
import { join } from "node:path"

import { expect, test } from "@playwright/test"
import { currentChannel } from "@workbench/packaging/channel"
import { currentLayout } from "@workbench/packaging/install"

import { ReleaseHost } from "../fixtures/release-host.ts"
import { Startup } from "../fixtures/startup.ts"
import { inUse, notice, openProgram } from "./opened.ts"

const PROGRAM = "/opt/Workbench Test/workbench-test"

test.skip(process.platform !== "linux", "Runs in tests/native/linux/Dockerfile")

test("#37 the member's own Workbench updates with its helper on, and both stay for the removal", async () => {
  const layout = currentLayout(currentChannel)
  const versions = layout.versions(PROGRAM)
  const program = layout.program(join(versions, "0.2.0"))
  const env = Object.fromEntries(Object.entries(process.env).flatMap(([name, value]) => value === undefined ? [] : [[name, value]]))
  const startup = new Startup({ home: homedir(), data: join(homedir(), ".config", "Workbench Test"), env })
  expect(await startup.helperPrograms()).toEqual([PROGRAM])
  const entries = await startup.entries()
  const host = await ReleaseHost.start()
  try {
    host.publish("0.2.0")
    const first = await openProgram(PROGRAM, host.switches, env)
    await expect(notice(first.window)).toContainText("0.2.0 is ready", { timeout: 120_000 })
    await first.leave()
    const second = await openProgram(PROGRAM, host.switches, env)
    await inUse(versions, "0.2.0")
    expect(await startup.helperPrograms()).toEqual([program])
    await second.leave()
    expect(await startup.entries()).toEqual(entries)
    expect(await startup.helperPrograms()).toEqual([program])
  } finally {
    await host.stop()
  }
})
