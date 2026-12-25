import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises"
import { basename, join, relative, sep } from "node:path"

import { verifyAuthenticode } from "@workbench/agents"
import { builtVideoToolsSchema, VIDEO_TOOLS_PARTS_FILE, videoToolsPartsSchema, type BuiltVideoTools, type VideoToolsParts } from "@workbench/contracts"
import { fileDigest, run } from "@workbench/programs"

import { folderSize } from "../folder-size.ts"
import { makeArchive, takeOutOfZstandard, tar } from "./archive.ts"
import { TOOLS, VIDEO_TOOLS_OUTPUT, videoToolsStem } from "./built.ts"
import { downloaded } from "./download.ts"
import { hearSample } from "./hear-sample.ts"
import { collectSourceCode } from "./source-code.ts"
import { FFMPEG, FFMPEG_LIBRARIES, FFMPEG_SOURCE, MICROSOFT_RUNTIME, OPENMP_RUNTIME, SAMPLE, SPEECH_MODEL, VOICE_DETECTION, WHISPER, WORKBENCH, type Part, type Source, type Target } from "./sources.ts"

/** Where every version is published, one release for each. No release of Workbench holds them. */
const RELEASES = "https://github.com/razvanpiticas/kyiaku-workbench/releases/download"

const WORK = join(VIDEO_TOOLS_OUTPUT, "work")

/** What the engine asks of ffmpeg: the encoder that always works, the sound's, the way from HDR to normal colour, what measures a finished sound, and what cleans a voice. */
const NEEDED_OF_FFMPEG = { "-encoders": ["libx264", "aac"], "-decoders": ["h264", "hevc", "libdav1d", "vp9"], "-filters": ["zscale", "tonemap", "ebur128", "highpass", "arnndn", "agate", "deesser", "dynaudnorm"] } as const

const { signal } = new AbortController()

function currentTarget(): Target {
  const target = `${process.platform}-${process.arch}`
  if (!isTarget(target)) throw new Error(`There are no video tools for ${target}`)
  return target
}

function isTarget(target: string): target is Target {
  return Object.hasOwn(FFMPEG.builds, target)
}

async function build(): Promise<void> {
  const target = currentTarget()
  const { version } = JSON.parse(await readFile(join(import.meta.dirname, "version.json"), "utf8")) as { version: string }
  await rm(TOOLS, { recursive: true, force: true })
  await rm(WORK, { recursive: true, force: true })
  await mkdir(WORK, { recursive: true })
  const parts = await collect(target)
  await writeFile(join(TOOLS, VIDEO_TOOLS_PARTS_FILE), `${JSON.stringify(parts, undefined, 2)}\n`)
  await prove(parts)
  await hearSample(TOOLS, parts, WORK, signal)
  await writeSources(version, target)
  const built = await pack(version, target)
  await rm(WORK, { recursive: true, force: true })
  console.log(`Made ${basename(built.url)}: ${Math.round(built.size / 1e6)} MB, ${Math.round(built.unpacked / 1e6)} MB unpacked`)
}

/** Puts every part into its place in `TOOLS`. */
async function collect(target: Target): Promise<VideoToolsParts> {
  const suffix = target.startsWith("win32") ? ".exe" : ""
  for (const folder of ["ffmpeg", "whisper", "models", "sample", "licenses"]) await mkdir(join(TOOLS, folder), { recursive: true })

  const ffmpeg = await unpacked("ffmpeg", FFMPEG.builds[target])
  for (const program of ["ffmpeg", "ffprobe"]) await copyFile(join(ffmpeg, "bin", `${program}${suffix}`), join(TOOLS, "ffmpeg", `${program}${suffix}`))
  await copyFile(join(ffmpeg, "LICENSE.txt"), join(TOOLS, "licenses", "ffmpeg.txt"))

  const whisper = await unpacked("whisper", WHISPER.builds[target])
  // A name that only points at another file becomes a file of its own, because a member's disk may know no links.
  for (const name of (await readdir(whisper)).filter(name => WHISPER.builds[target].files.test(name))) await copyFile(join(whisper, name), join(TOOLS, "whisper", name))
  await copyOpenMp(target)
  await copyRuntime(target)
  for (const text of partsOf(target).flatMap(({ licenseTexts }) => licenseTexts)) await copyFile(join(import.meta.dirname, "licenses", text), join(TOOLS, "licenses", text))
  await copyFile(join(import.meta.dirname, "..", "..", "LICENSE"), join(TOOLS, "licenses", "workbench.txt"))

  for (const model of [SPEECH_MODEL, VOICE_DETECTION]) await copyFile(await downloaded(model, signal), join(TOOLS, "models", model.file))
  const sample = join(import.meta.dirname, SAMPLE.file)
  if (await fileDigest(sample) !== SAMPLE.sha256) throw new Error("The sample isn't the one that sources.ts names")
  await copyFile(sample, join(TOOLS, "sample", SAMPLE.file))
  return videoToolsPartsSchema.parse({
    ffmpeg: `ffmpeg/ffmpeg${suffix}`,
    ffprobe: `ffmpeg/ffprobe${suffix}`,
    whisper: `whisper/whisper-cli${suffix}`,
    model: { file: `models/${SPEECH_MODEL.file}`, wordTimes: SPEECH_MODEL.wordTimes },
    voiceDetection: `models/${VOICE_DETECTION.file}`,
    sample: { file: `sample/${SAMPLE.file}`, heard: "sample/heard.json", levels: "sample/levels" },
  } satisfies VideoToolsParts)
}

/** Unpacks an archive, whose content stands in one folder. */
async function unpacked(name: string, source: Source): Promise<string> {
  const folder = join(WORK, name)
  await mkdir(folder)
  await tar(["-xf", await downloaded(source, signal)], folder)
  const [only, ...others] = await readdir(folder)
  if (only === undefined || others.length > 0) throw new Error(`${source.url} doesn't hold one folder`)
  return join(folder, only)
}

async function copyOpenMp(target: Target): Promise<void> {
  const build = OPENMP_RUNTIME.builds[target]
  if (build === undefined) return
  const folder = join(WORK, "openmp")
  await mkdir(folder)
  await takeOutOfZstandard(await downloaded(build, signal), build.inside, folder)
  await copyFile(join(folder, build.inside), join(TOOLS, "whisper", build.file))
}

async function copyRuntime(target: Target): Promise<void> {
  const files = MICROSOFT_RUNTIME.files[target]
  if (files.length === 0) return
  const programs = process.env["ProgramFiles(x86)"]
  if (programs === undefined) throw new Error("Windows didn't say where its programs are")
  const finder = join(programs, "Microsoft Visual Studio", "Installer", "vswhere.exe")
  const [, arch] = target.split("-")
  for (const { folder, file } of files) {
    const pattern = `VC\\Redist\\MSVC\\*\\${arch}\\Microsoft.VC*.${folder}\\${file}`
    const found = (await done(finder, ["-latest", "-products", "*", "-find", pattern])).trim().split(/\r?\n/).at(-1)
    if (!found) throw new Error(`The newest Visual Studio here has no ${file} for ${arch}. Add its C++ build tools for that kind of computer.`)
    await verifyAuthenticode({ file: found, env: process.env, cwd: WORK }, MICROSOFT_RUNTIME.publisher, signal)
    await copyFile(found, join(TOOLS, "whisper", file))
  }
}

/** Starts the video programs once on this computer. */
async function prove(parts: VideoToolsParts): Promise<void> {
  const at = (file: string) => join(TOOLS, file)
  for (const [list, names] of Object.entries(NEEDED_OF_FFMPEG)) {
    const known = await done(at(parts.ffmpeg), ["-hide_banner", list])
    for (const name of names) if (!known.split(/\s+/).includes(name)) throw new Error(`This ffmpeg has no ${name}`)
  }
  await done(at(parts.ffprobe), ["-v", "error", "-show_format", at(parts.sample.file)])
}

async function pack(version: string, target: Target): Promise<BuiltVideoTools> {
  const [os, arch] = target.split("-") as ["win32" | "linux", "x64" | "arm64"]
  const stem = videoToolsStem(os, arch)
  const file = await makeArchive(TOOLS, join(VIDEO_TOOLS_OUTPUT, stem))
  const built = builtVideoToolsSchema.parse({
    kind: "video-tools", version, os, arch,
    url: `${RELEASES}/video-tools-${version}/${basename(file)}`,
    digest: await fileDigest(file), size: (await stat(file)).size, unpacked: await folderSize(TOOLS),
  })
  await writeFile(join(VIDEO_TOOLS_OUTPUT, `${stem}.json`), `${JSON.stringify(built, undefined, 2)}\n`)
  return built
}

/** The parts of one computer's archive. */
function partsOf(target: Target): readonly (Part & { readonly from?: Source | undefined })[] {
  const openMp = OPENMP_RUNTIME.builds[target]
  return [
    { ...FFMPEG, from: FFMPEG.builds[target] },
    { ...WHISPER, from: WHISPER.builds[target] },
    ...openMp ? [{ ...OPENMP_RUNTIME, from: openMp }] : [],
    ...MICROSOFT_RUNTIME.files[target].length > 0 ? [MICROSOFT_RUNTIME] : [],
    { ...SPEECH_MODEL, from: SPEECH_MODEL },
    { ...VOICE_DETECTION, from: VOICE_DETECTION },
    SAMPLE,
    WORKBENCH,
  ]
}

/** Writes `SOURCES.txt`, which names every file of the archive with its licence. */
async function writeSources(version: string, target: Target): Promise<void> {
  const file = join(TOOLS, "SOURCES.txt")
  await writeFile(file, "")
  const entries = await readdir(TOOLS, { recursive: true, withFileTypes: true })
  const files = entries.filter(entry => entry.isFile()).map(entry => relative(TOOLS, join(entry.parentPath, entry.name)).split(sep).join("/")).sort()
  await writeFile(file, sourcesText(version, partsOf(target), files))
}

function sourcesText(version: string, parts: ReturnType<typeof partsOf>, files: readonly string[]): string {
  for (const file of files) if (parts.filter(({ holds }) => holds.test(file)).length !== 1) throw new Error(`sources.ts must name one part that ${file} belongs to`)
  return [
    `Video tools ${version} for Workbench`,
    "",
    "Workbench starts these programs, and none of them is a part of Workbench. Each one comes under its own licence.",
    ...parts.flatMap(({ name, version: which, license, holds, from }) => [
      "", name, `  Version: ${which}`, `  Licence: ${license}`, ...from ? [`  From: ${from.url}`, `  SHA-256: ${from.sha256}`] : [],
      "  Files:", ...files.filter(file => holds.test(file)).map(file => `    ${file}`),
    ]),
    "",
    "The source code of ffmpeg, of every library inside it, and the scripts that built them:",
    ...[...FFMPEG_SOURCE.map(({ file }) => file), FFMPEG_LIBRARIES].map(file => `  ${RELEASES}/video-tools-${version}/${file}`),
    "",
    "The libraries inside ffmpeg under a licence of the GNU project or Mozilla's, some of them only in the build for one kind of computer:",
    `  ${FFMPEG.copyleft.join(", ")}`,
    "",
  ].join("\n")
}

/** Answers what the program printed. One that fails ends the build with its own words. */
async function done(file: string, args: readonly string[], cwd = WORK): Promise<string> {
  const { code, stdout, stderr } = await run({ file, args, env: process.env, cwd }, signal)
  if (code !== 0) throw new Error(`${basename(file)} ended with ${code}: ${stderr}`)
  return stdout
}

/** `pnpm video-tools` makes the tools of this computer. `pnpm video-tools source-code` collects what is published beside them. */
if (import.meta.main) await (process.argv[2] === "source-code" ? collectSourceCode(signal) : build())
