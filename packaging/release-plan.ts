/**
 * `node packaging/release-plan.ts`: the version, tag, title and notes of the release that this push publishes. It reads
 * WORKBENCH_CHANNEL, GITHUB_RUN_NUMBER, the declared version in apps/desktop/package.json and the repository's tags,
 * writes artifacts/release-notes.md, and appends the plan to $GITHUB_OUTPUT when the release workflow runs it.
 */
import { execFileSync } from "node:child_process"
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { releaseSchema } from "@workbench/contracts"

import { currentChannel, type Channel } from "./channel.ts"

/** Marks main as KWB-5 left it: the base of the tests and the notes until the first production release. */
export const RELEASE_BASELINE = "release-baseline"

export interface ReleasePlan {
  /** "0.1.5", or "0.1.5-dev.42" on dev. */
  readonly version: string
  readonly tag: string
  /** "Workbench 0.1.5", "Workbench Dev 0.1.5-dev.42". */
  readonly title: string
  readonly prerelease: boolean
  /** The last production tag, or RELEASE_BASELINE before the first release: base of test:affected and of the notes. */
  readonly base: string
}

/** Only tags of this form are production releases. Dev tags and RELEASE_BASELINE never are. */
const PRODUCTION_TAG = /^v(\d+)\.(\d+)\.(\d+)$/

type Numbers = readonly [major: number, minor: number, patch: number]

/** Patch is the last production patch of the declared major and minor, plus 1. Dev releases build towards that version. */
export function planRelease({ channel, declared, tags, run }: {
  readonly channel: Channel
  /** The version in apps/desktop/package.json, which gives the major and minor. */
  readonly declared: string
  readonly tags: readonly string[]
  /** The workflow's run number, which tells dev releases apart. */
  readonly run: number
}): ReleasePlan {
  const [major, minor] = numbersOf(releaseSchema.shape.version.parse(declared))
  const released = tags.flatMap(tag => {
    const match = PRODUCTION_TAG.exec(tag)
    return match ? [{ tag, numbers: [Number(match[1]), Number(match[2]), Number(match[3])] as const }] : []
  }).sort((a, b) => compare(b.numbers, a.numbers))
  const [last] = released
  const base = last?.tag ?? (tags.includes(RELEASE_BASELINE) ? RELEASE_BASELINE : undefined)
  if (base === undefined) throw new Error(`No production tag and no ${RELEASE_BASELINE} tag to compare with`)
  if (last && compare([major, minor, Number.MAX_SAFE_INTEGER], last.numbers) < 0) {
    throw new Error(`apps/desktop/package.json declares ${major}.${minor}, older than the last release ${last.tag}`)
  }
  const patches = released.filter(({ numbers }) => numbers[0] === major && numbers[1] === minor).map(({ numbers }) => numbers[2])
  const core = `${major}.${minor}.${patches.length > 0 ? Math.max(...patches) + 1 : 0}`
  const version = versionOf(channel, core, run)
  return { version, tag: `v${version}`, title: `${channel.productName} ${version}`, prerelease: channel.name === "dev", base }
}

function versionOf(channel: Channel, core: string, run: number): string {
  switch (channel.name) {
    case "production":
      return core
    case "dev":
      if (!Number.isSafeInteger(run) || run < 1) throw new Error(`A dev release needs the workflow's run number, not ${run}`)
      return `${core}-dev.${run}`
    case "test":
      throw new Error("The test channel is never released")
  }
}

/** One line for each commit subject, in git's order. */
export function releaseNotes(subjects: readonly string[]): string {
  return subjects.map(subject => `- ${subject}\n`).join("")
}

function numbersOf(version: string): Numbers {
  const [major = 0, minor = 0, patch = 0] = version.split("-")[0]?.split(".").map(Number) ?? []
  return [major, minor, patch]
}

function compare(a: Numbers, b: Numbers): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
}

if (import.meta.main) {
  const root = join(import.meta.dirname, "..")
  const git = (...command: string[]) => execFileSync("git", command, { cwd: root, encoding: "utf8" }).split("\n").filter(line => line !== "")
  const { version: declared } = JSON.parse(await readFile(join(root, "apps", "desktop", "package.json"), "utf8")) as { version: string }
  const run = process.env["GITHUB_RUN_NUMBER"]
  if (run === undefined) throw new Error("GITHUB_RUN_NUMBER names the release workflow's run")
  const plan = planRelease({ channel: currentChannel, declared, tags: git("tag", "--list"), run: Number(run) })
  const notes = releaseNotes(git("log", "--format=%s", `${plan.base}..HEAD`))
  await mkdir(join(root, "artifacts"), { recursive: true })
  await writeFile(join(root, "artifacts", "release-notes.md"), notes)
  const outputs = Object.entries(plan).map(([name, value]) => `${name}=${String(value)}\n`).join("")
  console.log(outputs + `\nNotes since ${plan.base}:\n${notes}`)
  const githubOutput = process.env["GITHUB_OUTPUT"]
  if (githubOutput !== undefined) await appendFile(githubOutput, outputs)
}
