import { copyFile, mkdir, readdir, rm, stat, writeFile } from "node:fs/promises"
import { availableParallelism } from "node:os"
import { delimiter, join } from "node:path"

import { run } from "@workbench/programs"

import { tar } from "./archive.ts"
import { VIDEO_TOOLS_OUTPUT } from "./built.ts"
import { downloaded } from "./download.ts"
import { FFMPEG, FFMPEG_LIBRARIES, FFMPEG_SOURCE, type Target } from "./sources.ts"

/** What FFmpeg-Builds calls the computers. */
const BUILD_NAMES: Readonly<Record<Target, string>> = { "win32-x64": "win64", "win32-arm64": "winarm64", "linux-x64": "linux64", "linux-arm64": "linuxarm64" }

/** The largest file that a release of GitHub takes. */
const LARGEST_FILE = 2 * 1024 ** 3

/** Libraries that are fetched at the same time. Most of the time goes into waiting for their hosts. */
const AT_ONCE = 8

/**
 * Asks the build scripts which libraries stand in the build named by $1, and how each one is fetched: a name and a small
 * program for each, all ended by a zero byte.
 */
const LIST_LIBRARIES = `
set -e
source util/vars.sh "$1" ${FFMPEG.variant} ${FFMPEG.addin} >&2
source util/dl_functions.sh
for script in scripts.d/*.sh scripts.d/*/*.sh; do
  (
    source "$script"
    ffbuild_enabled || exit 0
    fetching=$(ffbuild_dockerdl)
    if [ -n "$SCRIPT_REPO" ] && [ -n "$fetching" ]; then printf '%s\\0%s\\0' "$(basename "$script" .sh)" "$fetching"; fi
  )
done`

interface Library {
  readonly name: string
  /** What the build scripts run in an empty folder to get the source at the version they pin. */
  readonly fetching: string
}

/**
 * Collects what is published beside the programs, because the licence of ffmpeg asks for it: its own source, the scripts
 * that built it with their patches, and the source of every library that any of the four builds holds, fetched by those
 * scripts' own steps. All of them, and not only those under a GPL: that licence covers the whole program.
 */
export async function collectSourceCode(signal: AbortSignal): Promise<void> {
  if (process.platform !== "linux") throw new Error("The source code is collected on Linux only, as the build scripts of ffmpeg do")
  for (const source of FFMPEG_SOURCE) await copyFile(await downloaded(source, signal), join(VIDEO_TOOLS_OUTPUT, source.file))

  const work = join(VIDEO_TOOLS_OUTPUT, "work-source")
  await rm(work, { recursive: true, force: true })
  const [scripts, libraries, programs] = [join(work, "scripts"), join(work, "libraries"), join(work, "programs")]
  for (const folder of [scripts, libraries, programs]) await mkdir(folder, { recursive: true })
  await tar(["-xzf", await downloaded(FFMPEG_SOURCE[1], signal), "--strip-components=1"], scripts)
  // The scripts' steps call these two by their names, as in the image that they run in.
  for (const program of ["git-mini-clone", "retry-tool"]) {
    await bash("install -m 755 \"$1\" \"$2\"", [join(scripts, "images", "base", `${program}.sh`), join(programs, program)], work, signal)
  }

  const all = await librariesOf(scripts, signal)
  const waiting = [...all]
  const env = { ...process.env, PATH: `${programs}${delimiter}${process.env["PATH"] ?? ""}`, GIT_TERMINAL_PROMPT: "0" }
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let next = waiting.shift(); next; next = waiting.shift()) await fetchLibrary(next, join(libraries, next.name), env, signal)
  }))
  await writeFile(join(libraries, "README.txt"), readme(all))

  const file = join(VIDEO_TOOLS_OUTPUT, FFMPEG_LIBRARIES)
  await rm(file, { force: true })
  await bash("tar --sort=name --owner=0 --group=0 --numeric-owner -cf - . | xz -T\"$1\" > \"$2\"", [String(availableParallelism()), file], libraries, signal)
  const { size } = await stat(file)
  if (size >= LARGEST_FILE) throw new Error(`${FFMPEG_LIBRARIES} has ${Math.round(size / 1e6)} MB, more than a release takes`)
  await rm(work, { recursive: true, force: true })
  console.log(`Made ${FFMPEG_LIBRARIES}: ${all.length} libraries, ${Math.round(size / 1e6)} MB`)
}

/** Every library of the four builds once. Two scripts may build the same source, and two builds usually share it. */
async function librariesOf(scripts: string, signal: AbortSignal): Promise<readonly Library[]> {
  const found = new Map<string, Library>()
  for (const build of Object.values(BUILD_NAMES)) {
    const said = (await bash(LIST_LIBRARIES, [build], scripts, signal)).split("\0")
    for (let at = 0; at + 1 < said.length; at += 2) {
      const [name = "", fetching = ""] = said.slice(at, at + 2)
      if (!found.has(fetching)) found.set(fetching, { name, fetching })
    }
  }
  const libraries = [...found.values()]
  for (const { name } of libraries) if (libraries.filter(other => other.name === name).length > 1) throw new Error(`Two versions of ${name} stand in the builds`)
  for (const needed of FFMPEG.copyleft) if (!libraries.some(({ name }) => name.replace(/^\d+-/, "") === needed)) throw new Error(`The build scripts name no ${needed}`)
  return libraries
}

async function fetchLibrary({ name, fetching }: Library, folder: string, env: NodeJS.ProcessEnv, signal: AbortSignal): Promise<void> {
  await mkdir(folder)
  // One step ends with autoreconf, which makes files out of the source and asks for a newer one than many systems have.
  await bash(`set -eo pipefail\nautoreconf() { :; }\n${fetching}`, [], folder, signal, env)
  // The history isn't source code, and takes far more room.
  await bash("find . \\( -name .git -o -name .svn \\) -prune -exec rm -rf {} +", [], folder, signal)
  if ((await readdir(folder)).length === 0) throw new Error(`Nothing was fetched for ${name}`)
  console.log(`Fetched ${name}`)
}

function readme(libraries: readonly Library[]): string {
  return [
    `The source code of every library inside ffmpeg and ffprobe ${FFMPEG.version}, as Workbench's video tools bring them.`,
    `The scripts in ${FFMPEG_SOURCE[1].file} fetched it by the steps below, apply their patches to it and build it.`,
    "Each library comes under its own licence, which stands in its folder.",
    ...libraries.flatMap(({ name, fetching }) => ["", name, ...fetching.split("\n").map(line => `  ${line}`)]),
    "",
  ].join("\n")
}

/** Runs a small program with the given arguments, and answers what it printed. */
async function bash(program: string, args: readonly string[], cwd: string, signal: AbortSignal, env = process.env): Promise<string> {
  const { code, stdout, stderr } = await run({ file: "bash", args: ["-c", program, "bash", ...args], env, cwd }, signal)
  if (code !== 0) throw new Error(`A step in ${cwd} ended with ${code}: ${stderr.slice(-4000)}`)
  return stdout
}
