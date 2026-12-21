/**
 * `pnpm test:affected [base] [--list]`: runs only the tests that the change since `base` can affect. The base is the
 * merge base with main unless named. It prints what it selected and why, then runs the type check, ESLint on the changed
 * files, the related unit tests and the selected Playwright specs of each project. `--list` only prints.
 * `--workers <n>` sets the end-to-end workers for this run.
 */
import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { join } from "node:path"

import { aloneSpecs, git, lines, PROJECTS, repositoryFiles, ROOT, select, TestGraph, untracked } from "./select.ts"

const args = process.argv.slice(2)
const listOnly = args.includes("--list")
const workersAt = args.indexOf("--workers")
const workers = workersAt >= 0 ? args[workersAt + 1] : undefined
const base = args.find((arg, index) => !arg.startsWith("--") && !(workersAt >= 0 && index === workersAt + 1)) ?? mergeBase()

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
const selection = select(changed, TestGraph.load(ROOT, repositoryFiles()))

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

const everything = selection.everything.length > 0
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

const { e2e, native, live } = selection.specs
const typeCheck = [node, bin("typescript/bin/tsc"), "--noEmit"]
const eslint = [node, bin("eslint/bin/eslint.js")]
const lint = everything ? [[...eslint, "."]] : lintFiles.length > 0 ? [[...eslint, "--no-warn-ignored", ...lintFiles]] : []
// The app is built beside the checks, for the Playwright specs.
const build = e2e.length + native.length + live.length > 0 ? [[node, join(ROOT, "packaging", "build.ts")]] : []
await step(["Type check", ...lint.length > 0 ? ["lint"] : [], ...build.length > 0 ? ["build"] : []].join(", "), typeCheck, ...lint, ...build)
const vitest = [node, bin("vitest/vitest.mjs")]
if (everything) await step("Unit tests", [...vitest, "run"])
else if (selection.related.length + selection.units.length > 0) {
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
if (native.length > 0) await step("Native", [node, ...playwright, "--project=native", ...native])
if (live.length > 0) {
  const logins = process.env["WORKBENCH_LIVE_ENV"] ?? join(ROOT, ".fuseki", ".env")
  if (!existsSync(logins)) {
    console.log(`\nThe live specs need the test logins in ${logins}, or another file named by WORKBENCH_LIVE_ENV.`)
    process.exit(1)
  }
  await step("Live", [node, `--env-file=${logins}`, ...playwright, "--project=live", ...live])
}
console.log(`\nEverything selected passed in ${seconds(started)}.`)
