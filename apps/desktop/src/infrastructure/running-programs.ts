import { readdir, readFile, readlink, realpath } from "node:fs/promises"
import { tmpdir } from "node:os"
import { sep } from "node:path"

import { powershell } from "@workbench/agents"
import { HELPER_SWITCH } from "@workbench/contracts"
import { run } from "@workbench/programs"

import { PlainError } from "./safe-cause.ts"

const SYSTEM_TIMEOUT_MS = 15_000
const END_TIMEOUT_MS = 10_000
const POLL_MS = 100

const WINDOWS_PROGRAMS = `Get-CimInstance Win32_Process | ForEach-Object {
  foreach ($folder in $env:WORKBENCH_FOLDERS.Split('|')) {
    if ($_.ExecutablePath -and $_.ExecutablePath.StartsWith($folder, 'OrdinalIgnoreCase') -and "$($_.CommandLine) ".Contains("$env:WORKBENCH_SWITCH")) { $_.ProcessId; break }
  }
}`

/** Ends every program whose file is inside one of these folders, whoever started it and whether or not it answers. */
export function endProgramsIn(...folders: string[]): Promise<void> {
  return endAll(folders, "")
}

/** Ends only the helpers among them, so Workbench itself may run from there too. */
export function endHelpersIn(...folders: string[]): Promise<void> {
  return endAll(folders, ` ${HELPER_SWITCH} `)
}

/** Takes a text the command line has to contain. */
async function endAll(existing: readonly string[], text: string): Promise<void> {
  // The system may name a program by the path it was started with, or by the one behind a link.
  const real = await Promise.all(existing.map(folder => realpath(folder)))
  const folders = [...new Set([...existing, ...real])].map(folder => `${folder}${sep}`)
  let until: number | undefined
  for (;;) {
    const running = await programsIn(folders, text)
    if (running.length === 0) return
    // Counts from the first attempt to end them. A busy Windows can take longer than this to name them at all.
    until ??= Date.now() + END_TIMEOUT_MS
    if (Date.now() > until) throw new PlainError("A program of another version didn't end")
    for (const id of running) end(id)
    await new Promise(resolve => setTimeout(resolve, POLL_MS))
  }
}

async function programsIn(folders: readonly string[], text: string): Promise<number[]> {
  const inside = (file: string) => folders.some(folder => file.startsWith(folder))
  switch (process.platform) {
    case "win32": {
      const { code, stdout } = await powershell(WINDOWS_PROGRAMS, { env: { ...process.env, WORKBENCH_FOLDERS: folders.join("|"), WORKBENCH_SWITCH: text }, cwd: tmpdir() }, limit())
      if (code !== 0) throw new PlainError(`Windows didn't list its programs (${code})`)
      return stdout.split(/\s+/).filter(Boolean).map(Number)
    }
    // Never run on a Mac yet.
    case "darwin": {
      const { stdout } = await run({ file: "/bin/ps", args: ["-xo", "pid=,args="], env: process.env, cwd: tmpdir() }, limit())
      return [...stdout.matchAll(/^\s*(\d+) (.+)$/gm)].flatMap(([, id, command = ""]) => inside(command) && `${command} `.includes(text) ? [Number(id)] : [])
    }
    default: {
      const ids = (await readdir("/proc")).filter(name => /^\d+$/.test(name))
      // Another account's programs, and those that just ended, name no file.
      const programs = await Promise.all(ids.map(async id => ({
        id: Number(id),
        file: await readlink(`/proc/${id}/exe`).catch(() => ""),
        // Chromium rewrites its own command line into one text.
        command: (await readFile(`/proc/${id}/cmdline`, "utf8").catch(() => "")).replaceAll("\0", " "),
      })))
      return programs.filter(({ file, command }) => inside(file) && `${command} `.includes(text)).map(({ id }) => id)
    }
  }
}

function end(id: number): void {
  try {
    process.kill(id, "SIGKILL")
  } catch {
    // It just ended, or the next look finds it again.
  }
}

function limit(): AbortSignal {
  return AbortSignal.timeout(SYSTEM_TIMEOUT_MS)
}
