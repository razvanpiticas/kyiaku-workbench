import { execFileSync } from "node:child_process"
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { expect, test } from "@playwright/test"

import { createSchedulerEntries } from "../../apps/desktop/src/infrastructure/routines/scheduler-entries.ts"
import { routines, TEST_PRODUCT } from "./plugin-entry.ts"

test.skip(process.platform !== "linux", "Runs in tests/native/linux/Dockerfile")

const { pluginEntry: { marker } } = TEST_PRODUCT
const crontab = () => execFileSync("crontab", ["-l"], { encoding: "utf8" })

test("Move from the plugin to Workbench: the routine's line goes, and every other line of the crontab stays as it was", async () => {
  const { moved, other } = routines()
  const entries = createSchedulerEntries([TEST_PRODUCT])
  // This member has no crontab yet, which is no failure.
  expect(await entries.isThere(TEST_PRODUCT.id, moved)).toBe(false)

  /** What plugin 0.7.14 wrote, and what it writes now. */
  const earlier = (routine: string) => `0 8,16 * * * cd '/home/member/shop' && claude -p 'Run "100%".' --permission-mode auto --permission-prompts none # ${marker}:${routine}`
  const current = (routine: string) => `0 1 * * * cd '/home/member/shop' && PATH='/usr/local/bin:/usr/bin' '/usr/local/bin/codex' exec 'Run it.' --sandbox workspace-write # ${marker}:${routine}`
  const own = ["# the member's own jobs", "MAILTO=\"\"", "", "0 4 * * * /usr/local/bin/backup.sh # ștergere la \\%H"]
  const write = (lines: readonly string[]) => execFileSync("crontab", ["-"], { input: lines.map(line => `${line}\n`).join("") })
  const folder = await mkdtemp(join(tmpdir(), "workbench-plugin-"))
  const path = process.env["PATH"]
  try {
    for (const line of [earlier, current]) {
      write([...own, line(moved), current(other)])
      expect(await entries.isThere(TEST_PRODUCT.id, moved)).toBe(true)
      expect(await entries.remove(TEST_PRODUCT.id, moved)).toBeUndefined()
      expect(crontab()).toBe([...own, current(other), ""].join("\n"))
      expect(await entries.isThere(TEST_PRODUCT.id, moved)).toBe(false)
    }

    // A crontab that can't be read is never written: what was in it would be gone.
    write([...own, current(moved)])
    await writeFile(join(folder, "crontab"), "#!/bin/sh\n[ \"$1\" = -l ] && { echo 'crontab: permission denied' >&2; exit 1; }\nexec /usr/bin/crontab \"$@\"\n")
    await chmod(join(folder, "crontab"), 0o755)
    process.env["PATH"] = `${folder}:${path}`
    await expect(entries.remove(TEST_PRODUCT.id, moved)).rejects.toThrow("the crontab couldn't be read")
    process.env["PATH"] = path
    expect(crontab()).toContain(current(moved))
  } finally {
    process.env["PATH"] = path
    execFileSync("crontab", ["-r"])
    await rm(folder, { recursive: true, force: true })
  }
})
