import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { chown, mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { promisify } from "node:util"

import { expect, test } from "@playwright/test"
import { currentChannel } from "@workbench/packaging/channel"

import { hasCodex } from "./publishers.linux.ts"

const run = promisify(execFile)
const ENTRY = `${currentChannel.startupEntry}.desktop`

test.skip(process.platform !== "linux", "Runs in tests/native/linux/Dockerfile")

test("#39 removing the package takes its startup entries and video tools, and keeps the agents", async () => {
  await autostart("/home/member", ENTRY)
  // One account's broken entry must not keep the others' helpers and updates on the computer.
  await autostart("/home/neighbour", "independent.desktop")
  await mkdir(join("/home/neighbour/.config/autostart", ENTRY))
  await autostart("/home/member", "independent.desktop")
  const video = "/home/member/.config/Workbench Test/video"
  await run("runuser", ["-u", "member", "--", "mkdir", "-p", join(video, "tools", "1.0.0"), join(video, "cache"), join(video, "exports")])
  const withCodex = await hasCodex(test.info())
  const agents = ["/home/member/.local/bin/claude", ...withCodex ? ["/home/member/.local/bin/codex", "/home/member/.codex/config.toml"] : []]
  for (const file of agents) expect(existsSync(file), file).toBe(true)
  // The member's helper comes from the update.
  expect(await helpers()).toEqual([expect.stringContaining("/home/member/.local/share/workbench-test/versions/0.2.0/workbench-test")])

  await run("apt-get", ["remove", "-y", "workbench-test"])
  expect(await helpers()).toEqual([])
  expect(existsSync("/opt/Workbench Test")).toBe(false)
  expect(existsSync("/home/member/.local/share/workbench-test")).toBe(false)
  expect(existsSync("/home/member/.config/Workbench Test/settings.json")).toBe(true)
  for (const folder of ["tools", "cache", "exports"]) expect(await readdir(video)).not.toContain(folder)
  expect(existsSync("/usr/bin/workbench-test")).toBe(false)
  expect(existsSync("/usr/share/applications/workbench-test.desktop")).toBe(false)
  expect(existsSync(join("/home/member/.config/autostart", ENTRY))).toBe(false)
  expect(existsSync("/home/member/.config/autostart/independent.desktop")).toBe(true)
  for (const file of agents) expect(existsSync(file), file).toBe(true)
  const { stdout } = await run("runuser", ["-u", "member", "--", "/bin/bash", "-lc", `claude --version${withCodex ? "; codex --version" : ""}`])
  expect(stdout).toMatch(withCodex ? /\(Claude Code\)[\s\S]*codex-cli/ : /\(Claude Code\)/)
})

/** Every helper of the installed Workbench, whoever runs it. */
async function helpers(): Promise<string[]> {
  const pids = (await readdir("/proc")).filter(name => /^\d+$/.test(name))
  const commands = await Promise.all(pids.map(pid => readFile(`/proc/${pid}/cmdline`, "utf8").catch(() => "")))
  return commands.filter(command => /^\S*\/(Workbench Test|workbench-test)\//.test(command) && command.replaceAll("\0", " ").includes(" --helper "))
}

/** Writes an entry as the member who owns the home folder. */
async function autostart(home: string, name: string): Promise<void> {
  const folder = join(home, ".config", "autostart")
  const [, , uid, gid] = (await readFile("/etc/passwd", "utf8")).split("\n").map(line => line.split(":")).find(fields => fields[5] === home) ?? []
  for (const path of [join(home, ".config"), folder]) {
    await mkdir(path, { recursive: true })
    await chown(path, Number(uid), Number(gid))
  }
  await writeFile(join(folder, name), "[Desktop Entry]\nType=Application\nName=Test\nExec=true\n")
}
