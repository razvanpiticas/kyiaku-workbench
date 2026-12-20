import { randomUUID } from "node:crypto"
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { expect, test } from "@playwright/test"
import { currentChannel } from "@workbench/packaging/channel"

import { createLoginRegistration } from "../../apps/desktop/src/infrastructure/login-registration.ts"

test.skip(process.platform !== "win32", "Windows task")

/** Leaves a file that names its priority, then takes its time to end. It shows no window. */
const PROGRAM = `
var id = WScript.Arguments(0)
var files = new ActiveXObject("Scripting.FileSystemObject")
var processes = new Enumerator(GetObject("winmgmts:").ExecQuery("SELECT Priority, CommandLine FROM Win32_Process WHERE Name = 'wscript.exe'"))
var priority = ""
for (; !processes.atEnd(); processes.moveNext()) if (String(processes.item().CommandLine).indexOf(id) !== -1) priority = processes.item().Priority
files.CreateTextFile(WScript.ScriptFullName.replace("program.js", "run-" + priority + "-" + files.GetTempName())).Close()
WScript.Sleep(8000)
`
/** What Windows gives a program that a member starts. A task's own default is below it. */
const NORMAL_PRIORITY = 8

test("#34 and #37 the task starts the next helper while the one before it still ends, and as fast as any other program", async () => {
  const folder = await mkdtemp(join(tmpdir(), "workbench-task-"))
  const program = join(folder, "program.js")
  await writeFile(program, PROGRAM)
  const id = randomUUID()
  const task = createLoginRegistration({
    name: `${currentChannel.startupEntry}.test-${id}`, label: "Workbench test", folder, launchArgs: [],
    file: join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "wscript.exe"), args: ["//B", "//E:JScript", program, id],
  })
  const runs = async () => (await readdir(folder)).filter(name => name.startsWith("run-")).map(name => Number(name.split("-")[1]))
  try {
    await task.register()
    await task.start()
    await expect.poll(runs).toHaveLength(1)
    await task.start()
    await expect.poll(runs).toEqual([NORMAL_PRIORITY, NORMAL_PRIORITY])
  } finally {
    await task.remove()
    await expect.poll(() => rm(folder, { recursive: true, force: true }).then(() => true, () => false), { timeout: 20_000 }).toBe(true)
  }
})
