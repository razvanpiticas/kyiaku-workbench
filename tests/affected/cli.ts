/**
 * `pnpm test:affected [base] [--list]`: runs only the tests that the change since `base` can affect. The base is the
 * merge base with main unless named. It prints what it selected and why, then runs the type check, ESLint on the changed
 * files, the related unit tests and the selected Playwright specs of each project. `--list` only prints.
 * `--workers <n>` sets the end-to-end workers for this run. `--linux` prints only the Linux container's part of the
 * selection made on Windows, on one line: `everything`, `nothing`, or the spec files for `run.sh`.
 * A release splits its run into lanes that run at the same time: `--no-native` runs everything but the native specs, and
 * `--native-shard <k>/<n>` runs only the k-th of n equal parts of the native specs, with the build and packages they need.
 * `--no-live` leaves out the live specs, and `--live-only` runs only them, with the build they need. The specs of the video
 * engine need the tools that `pnpm video-tools` makes, and no lane but the whole run has them.
 */
import { spawn } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

import { LOCK, onlyEngineChanged } from "./engine-lock.ts"
import { aloneSpecs, changedFields, changedLines, git, lines, PROJECTS, repositoryFiles, ROOT, select, TestGraph, untracked } from "./select.ts"

const args = process.argv.slice(2)
const listOnly = args.includes("--list")
const linuxOnly = args.includes("--linux")
const withoutNative = args.includes("--no-native")
const withoutLive = args.includes("--no-live")
const liveOnly = args.includes("--live-only")
const valueOf = (flag: string) => args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined
const values = new Set(["--workers", "--native-shard"].filter(flag => args.includes(flag)).map(flag => args.indexOf(flag) + 1))
const workers = valueOf("--workers")
const nativeShard = valueOf("--native-shard")
if (nativeShard !== undefined && !/^[1-9]\d*\/[1-9]\d*$/.test(nativeShard)) throw new Error(`--native-shard takes <k>/<n>, such as 2/6, not ${nativeShard}`)
if ([nativeShard !== undefined, withoutNative || withoutLive, liveOnly].filter(Boolean).length > 1) throw new Error("--native-shard, --live-only and --no-native or --no-live exclude each other")
const base = args.find((arg, index) => !arg.startsWith("--") && !values.has(index)) ?? mergeBase()

function mergeBase(): string {
  for (const main of ["main", "origin/main"]) {
    try {
      return git("merge-base", "HEAD", main)
    } catch {
      // The next name.
    }
  }
  throw new Error("No branch main to compare with. Name the base: pnpm test:affected <commit>")
}

const changed = [...new Set([...lines(git("diff", "--name-only", base)), ...untracked()])].sort()
/** A file's text at the base, or undefined when it wasn't there. */
function atBase(path: string): string | undefined {
  try {
    return git("show", `${base}:${path}`)
  } catch {
    return undefined
  }
}
const now = (path: string) => existsSync(join(ROOT, path)) ? readFileSync(join(ROOT, path), "utf8") : undefined
// The container's part is what the selection on Windows leaves to it, wherever this runs.
const selection = select(
  changed, TestGraph.load(ROOT, repositoryFiles()), linuxOnly ? "win32" : process.platform,
  path => changedFields(atBase(path), now(path)), path => changedLines(git("diff", "-U0", base, "--", path)),
  path => now(path) === undefined,
  changed.includes(LOCK) && onlyEngineChanged(atBase(LOCK), now(LOCK)),
)

if (linuxOnly) {
  const { everything, elsewhere: { linux } } = selection
  console.log(everything.length > 0 ? "everything" : linux.length === 0 ? "nothing" : linux.join(" "))
  process.exit(0)
}

console.log(`Changed since ${base.slice(0, 12)}: ${changed.length} files`)
for (const path of changed.slice(0, 40)) console.log(`  ${path}`)
if (changed.length > 40) console.log(`  and ${changed.length - 40} more`)
if (selection.ignored.length > 0) console.log(`Selects nothing: ${selection.ignored.join(", ")}`)
if (selection.everything.length > 0) {
  console.log("\nEverything runs, because:")
  for (const reason of selection.everything) console.log(`  ${reason}`)
} else {
  console.log("\nSelected:")
  for (const [test, reasons] of [...selection.why].sort(([a], [b]) => a.localeCompare(b))) {
    console.log(`  ${test}`)
    for (const reason of new Set(reasons)) console.log(`      ${reason}`)
  }
  if (selection.related.length > 0) console.log(`  and the unit tests that import ${selection.related.join(", ")}`)
  const wholeNames = { lint: "ESLint on every file", units: "every unit test", list: "Playwright lists every spec of every project" }
  for (const check of selection.whole) console.log(`  ${wholeNames[check]}`)
}
for (const project of PROJECTS) {
  const specs = selection.specs[project]
  console.log(`\n${project}: ${specs.length === 0 ? "nothing" : specs.join(" ")}`)
}
if (selection.elsewhere.linux.length > 0) {
  console.log(`\nIn the Linux container: sh tests/native/linux/run.sh ${selection.elsewhere.linux.join(" ")}`)
}
if (selection.elsewhere.win32.length > 0) console.log(`\nOnly on Windows: ${selection.elsewhere.win32.join(" ")}`)

if (listOnly) process.exit(0)

const whole = new Set(selection.whole)
const node = process.execPath
const bin = (name: string) => join(ROOT, "node_modules", name)
const playwright = [bin("@playwright/test/cli.js"), "test"]
const lintFiles = selection.lint.filter(file => existsSync(join(ROOT, file)))
const started = Date.now()

/** Runs the commands side by side, and stops everything when one of them fails. */
async function step(name: string, ...commands: (readonly string[])[]): Promise<void> {
  const begin = Date.now()
  console.log(`\n== ${name}`)
  const codes = await Promise.all(commands.map(([program = node, ...rest]) => new Promise<number>(resolve => {
    spawn(program, rest, { cwd: ROOT, stdio: "inherit" }).on("exit", code => resolve(code ?? 1)).on("error", () => resolve(1))
  })))
  const failed = codes.find(code => code !== 0)
  if (failed !== undefined) {
    console.log(`\n${name} failed after ${seconds(begin)}. Fix it and run pnpm test:affected again.`)
    process.exit(failed)
  }
  console.log(`== ${name}: passed in ${seconds(begin)}`)
}

const seconds = (since: number) => `${Math.round((Date.now() - since) / 1000)} s`

// A lane of a release runs its own part. The checks and unit tests run in the lane without the native specs.
const isLane = nativeShard !== undefined || withoutNative || withoutLive || liveOnly
const { e2e, native, live } = nativeShard !== undefined ? { e2e: [], native: selection.specs.native, live: [] }
  : liveOnly ? { e2e: [], native: [], live: selection.specs.live }
    : { ...selection.specs, native: withoutNative ? [] : selection.specs.native, live: withoutLive ? [] : selection.specs.live }
const video = isLane ? [] : selection.specs.video
const checking = nativeShard === undefined && !liveOnly
const typeCheck = [node, bin("typescript/bin/tsc"), "--noEmit"]
const eslint = [node, bin("eslint/bin/eslint.js")]
const lint = !checking ? [] : whole.has("lint") ? [[...eslint, "."]] : lintFiles.length > 0 ? [[...eslint, "--no-warn-ignored", ...lintFiles]] : []
// The app is built beside the checks, for the Playwright specs.
const build = e2e.length + native.length + live.length > 0 ? [[node, join(ROOT, "packaging", "build.ts")]] : []
// Listing loads the config and every spec of every project, which proves that each is still found. The live specs read
// the test logins as they load, so they are listed only where the logins are.
const logins = process.env["WORKBENCH_LIVE_ENV"] ?? join(ROOT, ".fuseki", ".env")
const list = checking && whole.has("list") ? [
  ...["e2e", "e2e-alone", "native", "video"].map(project => [node, ...playwright, "--list", `--project=${project}`]),
  ...existsSync(logins) ? [[node, `--env-file=${logins}`, ...playwright, "--list", "--project=live"]] : [],
] : []
const first = [...checking ? [typeCheck] : [], ...lint, ...list, ...build]
const checks = [...checking ? ["Type check"] : [], ...lint.length > 0 ? ["lint"] : [], ...list.length > 0 ? ["the list of specs"] : [], ...build.length > 0 ? ["build"] : []]
if (first.length > 0) await step(checks.join(", "), ...first)
const vitest = [node, bin("vitest/vitest.mjs")]
// A native lane leaves the unit tests to the lane without the native specs.
if (checking && whole.has("units")) await step("Unit tests", [...vitest, "run"])
else if (checking && selection.related.length + selection.units.length > 0) {
  await step("Unit tests", [...vitest, "related", "--run", "--passWithNoTests", ...selection.related, ...selection.units])
}
// The native specs install the packages, and the update specs the signed releases of tests/fixtures/package-updates.ts.
if (native.length > 0) {
  await step("Packages", [node, join(ROOT, "packaging", "package.ts")])
  await step("Releases", [node, join(ROOT, "tests", "fixtures", "package-updates.ts")])
}
const alone = aloneSpecs(e2e)
const together = e2e.filter(spec => !alone.includes(spec))
if (together.length > 0) await step("End-to-end", [node, ...playwright, "--project=e2e", ...(workers ? ["--workers", workers] : []), ...together])
if (alone.length > 0) await step("End-to-end, one at a time", [node, ...playwright, "--project=e2e-alone", ...alone])
if (video.length > 0) await step("Video engine", [node, ...playwright, "--project=video", ...video])
if (native.length > 0) await step("Native", [node, ...playwright, "--project=native", ...nativeShard ? [`--shard=${nativeShard}`] : [], ...native])
if (live.length > 0) {
  if (!existsSync(logins)) {
    console.log(`\nThe live specs need the test logins in ${logins}, or another file named by WORKBENCH_LIVE_ENV.`)
    process.exit(1)
  }
  await step("Live", [node, `--env-file=${logins}`, ...playwright, "--project=live", ...live])
}
console.log(`\nEverything selected passed in ${seconds(started)}.`)
