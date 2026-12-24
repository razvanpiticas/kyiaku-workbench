import { existsSync } from "node:fs"
import { mkdir, rename, rm } from "node:fs/promises"
import { basename, join } from "node:path"

import { downloadVerified, fileDigest } from "@workbench/programs"

import { VIDEO_TOOLS_OUTPUT } from "./built.ts"
import type { Source } from "./sources.ts"

const DOWNLOADS = join(VIDEO_TOOLS_OUTPUT, "downloads")

/** Fetches a file once and checks it at every build. Answers where it stands. */
export async function downloaded({ url, sha256 }: Source, signal: AbortSignal): Promise<string> {
  const file = join(DOWNLOADS, `${sha256.slice(0, 12)}-${decodeURIComponent(basename(url))}`)
  if (existsSync(file) && await fileDigest(file) === sha256) return file
  await mkdir(DOWNLOADS, { recursive: true })
  // The rest of a build that ended in the middle, or a file that lost something.
  for (const old of [file, `${file}.part`]) await rm(old, { force: true })
  console.log(`Fetching ${url}`)
  await downloadVerified({ fetch: (address, init) => fetch(address, init) }, { url, digest: sha256, file: `${file}.part` }, signal)
  await rename(`${file}.part`, file)
  return file
}
