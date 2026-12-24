/**
 * The name of every file a GitHub release holds. `node packaging/release-files.ts <folder>`, with WORKBENCH_CHANNEL set,
 * checks that the folder holds exactly the channel's files: it names each missing or extra file and exits 1.
 */
import { readdir } from "node:fs/promises"

import type { Release } from "@workbench/contracts"

import { currentChannel, type Channel } from "./channel.ts"
import { linuxLayout } from "./linux/install.ts"
import { latestManifest } from "./release.ts"
import { windowsLayout } from "./windows/install.ts"

/** The system's word in a file name. */
const SYSTEMS: Readonly<Record<Release["os"], string>> = { win32: "win", linux: "linux", darwin: "mac" }

const ARCHES: readonly Release["arch"][] = ["x64", "arm64"]

/** The GPG key that made every .asc file, exported by the release workflow. */
export const RELEASE_KEY_FILE = "workbench-release-key.asc"

/**
 * "workbench-win-x64": the start of every file of one build. It holds no version, so the newest release's files keep their
 * names, and it names the arch the same way for every package kind.
 */
export function fileStem({ executable }: Pick<Channel, "executable">, os: Release["os"], arch: Release["arch"]): string {
  return `${executable}-${SYSTEMS[os]}-${arch}`
}

/** Every file a channel's GitHub release holds: installers, update archives, manifests, .asc files and the key. */
export function releaseFiles(channel: Channel): readonly string[] {
  const builds = (os: Release["os"]) => ARCHES.map(arch => ({ stem: fileStem(channel, os, arch), manifest: latestManifest(channel, os, arch) }))
  const [windows, linux] = [builds("win32"), builds("linux")]
  // An archive's kind doesn't depend on where the system or the home folder is.
  const [zip, tarball] = [windowsLayout(channel, "").archive, linuxLayout(channel, "").archive]
  return [
    ...windows.map(({ stem }) => `${stem}.exe`), ...linux.map(({ stem }) => `${stem}.deb`), ...linux.map(({ stem }) => `${stem}.rpm`),
    ...windows.map(({ stem }) => `${stem}.${zip}`), ...linux.map(({ stem }) => `${stem}.${tarball}`),
    ...[...windows, ...linux].map(({ manifest }) => manifest),
    ...linux.flatMap(({ stem, manifest }) => [`${stem}.deb`, `${stem}.rpm`, `${stem}.${tarball}`, manifest].map(file => `${file}.asc`)),
    RELEASE_KEY_FILE,
  ]
}

if (import.meta.main) {
  const [folder] = process.argv.slice(2)
  if (folder === undefined) throw new Error("Name the folder to check: node packaging/release-files.ts <folder>")
  const expected = releaseFiles(currentChannel)
  const found = (await readdir(folder, { withFileTypes: true })).filter(entry => entry.isFile()).map(entry => entry.name)
  const missing = expected.filter(file => !found.includes(file))
  const extra = found.filter(file => !expected.includes(file)).sort()
  for (const file of missing) console.log(`Missing: ${file}`)
  for (const file of extra) console.log(`Not a release file: ${file}`)
  if (missing.length + extra.length > 0) process.exit(1)
  console.log(`${folder} holds the ${expected.length} files of a ${currentChannel.productName} release.`)
}
