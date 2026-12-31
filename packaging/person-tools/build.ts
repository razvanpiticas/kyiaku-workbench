import { copyFile, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises"
import { basename, join } from "node:path"

import { builtPersonDownloadSchema, PHOTO_MODEL, signedFileSchema } from "@workbench/contracts"
import { fileDigest } from "@workbench/programs"

import { folderSize } from "../folder-size.ts"
import { makeArchive, tar } from "../video-tools/archive.ts"
import { downloaded } from "../video-tools/download.ts"
import { PERSON_OUTPUT, personToolsStem } from "./built.ts"
import { SOURCES } from "./sources.ts"

const TOOLS = join(PERSON_OUTPUT, "person-tools")
const RELEASES = "https://github.com/razvanpiticas/kyiaku-workbench/releases/download/person-tools-"
const { signal } = new AbortController()

async function runtime(os: string, arch: string): Promise<void> {
  const module = (name: string) => join(TOOLS, "node_modules", "onnxruntime-" + name)
  const binaries = "package/bin/napi-v6/" + os + "/" + arch
  for (const name of ["node", "common"] as const) {
    await mkdir(module(name), { recursive: true })
    const archive = await downloaded(SOURCES[name], signal)
    await tar(["-xf", archive, "--strip-components", "1", "package/package.json", "package/dist", ...name === "node" ? [binaries] : []], module(name))
  }
}

async function notices(windows: boolean): Promise<void> {
  const folder = join(TOOLS, "licenses")
  await mkdir(folder, { recursive: true })
  for (const file of ["weights", "longpipe", "photograph", "runtime", "third-party", ...windows ? ["directml", "dxcompiler"] : []]) {
    const name = file + ".txt"
    await copyFile(join(import.meta.dirname, "licenses", name), join(folder, name))
  }
  const texts = [
    "Workbench person tools",
    "ONNX Runtime 1.31.1 (MIT) including the Node binding and common runtime. See runtime.txt and third-party.txt.",
    ...windows ? ["DirectML and DirectX Shader Compiler for Windows. See directml.txt and dxcompiler.txt."] : [],
    "Longpipe XL for clips (MIT). See longpipe.txt and weights.txt.",
    "BiRefNet portrait for photographs (separate download, MIT). See photograph.txt.",
    "All licence texts are in licenses/.",
    "",
    ...Object.values(SOURCES).flatMap(({ url, sha256 }) => [url, "SHA-256 " + sha256]),
  ]
  await writeFile(join(TOOLS, "SOURCES.txt"), texts.join("\n") + "\n")
}

/** One archive per computer. All four lists name the same second file, the photograph model. */
async function build(): Promise<void> {
  const os = signedFileSchema.shape.os.parse(process.platform)
  const arch = signedFileSchema.shape.arch.parse(process.arch)
  if (os === "darwin") throw new Error("The person tools are for Windows and Linux.")
  const { version } = signedFileSchema.pick({ version: true }).parse(JSON.parse(await readFile(join(import.meta.dirname, "version.json"), "utf8")))
  await rm(TOOLS, { recursive: true, force: true })
  await mkdir(TOOLS, { recursive: true })
  await runtime(os, arch)
  await notices(os === "win32")
  for (const name of ["matte", "flow"] as const) await copyFile(await downloaded(SOURCES[name], signal), join(TOOLS, name + ".onnx"))
  const stem = personToolsStem(os, arch)
  const file = await makeArchive(TOOLS, join(PERSON_OUTPUT, stem))
  const photo = join(PERSON_OUTPUT, PHOTO_MODEL)
  await copyFile(await downloaded(SOURCES.photograph, signal), photo)
  const size = (await stat(photo)).size
  const common = { version, os, arch }
  const release = RELEASES + version + "/"
  const built = builtPersonDownloadSchema.parse({
    clips: {
      ...common, kind: "person-tools", url: release + basename(file),
      digest: await fileDigest(file), size: (await stat(file)).size, unpacked: await folderSize(TOOLS),
    },
    photographs: { ...common, kind: "person-photographs", url: release + PHOTO_MODEL, digest: await fileDigest(photo), size, unpacked: size },
  })
  await writeFile(join(PERSON_OUTPUT, stem + ".json"), JSON.stringify(built, undefined, 2) + "\n")
}

if (import.meta.main) await build()
