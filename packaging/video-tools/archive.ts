import { spawn } from "node:child_process"
import { createReadStream } from "node:fs"
import { readdir, rm } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import { pipeline } from "node:stream/promises"
import { constants, createZstdDecompress } from "node:zlib"

import { run } from "@workbench/programs"

import { currentChannel } from "../channel.ts"
import { currentLayout } from "../install.ts"

/** The system's own command, which on Windows also knows zip files. Workbench unpacks with the same one. */
const TAR = process.platform === "win32" ? join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "tar.exe") : "tar"

/** The longest reach back that a Zstandard file may ask for. LLVM packs with it, and the tar of Windows refuses that. */
const LONGEST_WINDOW = 31

export async function tar(args: readonly string[], cwd: string): Promise<void> {
  const { code, stderr } = await run({ file: TAR, args, env: process.env, cwd }, new AbortController().signal)
  if (code !== 0) throw new Error(`tar ended with ${code}: ${stderr}`)
}

/** Takes one file out of a `.tar.zst` into the folder, below the folders that it stands in there. */
export async function takeOutOfZstandard(archive: string, inside: string, folder: string): Promise<void> {
  const unpacking = spawn(TAR, ["-xf", "-", inside], { cwd: folder, stdio: ["pipe", "inherit", "inherit"], windowsHide: true })
  const ended = new Promise<number | null>((resolve, reject) => unpacking.once("error", reject).once("close", resolve))
  await pipeline(createReadStream(archive), createZstdDecompress({ params: { [constants.ZSTD_d_windowLogMax]: LONGEST_WINDOW } }), unpacking.stdin)
  const code = await ended
  if (code !== 0) throw new Error(`tar ended with ${code}`)
}

/**
 * Makes the archive that Workbench unpacks on this kind of computer, and answers its file. As in the updates of
 * Workbench, a zip holds the files themselves, and a tar.gz one folder with them.
 */
export async function makeArchive(folder: string, stem: string): Promise<string> {
  const { archive } = currentLayout(currentChannel)
  const file = `${stem}.${archive}`
  await rm(file, { force: true })
  if (archive === "zip") await tar(["-a", "-cf", file, ...await readdir(folder)], folder)
  else await tar(["-czf", file, basename(folder)], dirname(folder))
  return file
}
