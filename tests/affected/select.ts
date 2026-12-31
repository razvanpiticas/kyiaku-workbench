import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { dirname, join, posix } from "node:path"

import { ENGINE_MANIFEST, LOCK } from "./engine-lock.ts"
import type { Project, Rows, Specs, Whole } from "./entry.ts"
import { ALONE, ALSO_ON_LINUX, EVERYTHING, IMPORT_ROW, MANIFESTS, MAP, NOTHING, QUIET_FIELDS, WINDOWS_ONLY } from "./map.ts"

export const PROJECTS: readonly Project[] = ["e2e", "native", "live", "video"]

/** What a change selects, and why. */
export interface Selection {
  /** The reasons that select everything. Empty when the selection is by change. */
  readonly everything: readonly string[]
  /** Each selected test, unit tests included, with the changed paths and reasons that selected it. */
  readonly why: ReadonlyMap<string, readonly string[]>
  /** Changed source files, for `vitest related`. */
  readonly related: readonly string[]
  /** Vitest files to run in any case. */
  readonly units: readonly string[]
  /** Changed files that ESLint reads. */
  readonly lint: readonly string[]
  /** Selected Playwright specs of each project that run on this platform. */
  readonly specs: Readonly<Record<Project, readonly string[]>>
  /** Selected specs that run only on another platform, by the platform. */
  readonly elsewhere: Readonly<Record<"linux" | "win32", readonly string[]>>
  /** Changed paths that select nothing, such as documents. */
  readonly ignored: readonly string[]
  /** Checks of the whole checkout that the change needs, besides the selected tests. */
  readonly whole: readonly Whole[]
}

/** The top-level fields of a manifest that differ between two of its texts. Undefined when either is missing or no JSON. */
export function changedFields(before: string | undefined, after: string | undefined): string[] | undefined {
  if (before === undefined || after === undefined) return undefined
  let old: Record<string, unknown>, now: Record<string, unknown>
  try {
    old = JSON.parse(before) as Record<string, unknown>
    now = JSON.parse(after) as Record<string, unknown>
  } catch {
    return undefined
  }
  const keys = new Set([...Object.keys(old), ...Object.keys(now)])
  return [...keys].filter(key => JSON.stringify(old[key]) !== JSON.stringify(now[key])).sort()
}

/** The lines that a change of one file adds and takes away. */
export interface LineChange {
  readonly added: readonly string[]
  readonly taken: readonly string[]
}

/** What a diff of one file without context changes, or undefined when it changes no line. */
export function changedLines(diff: string): LineChange | undefined {
  const [, ...hunks] = diff.split(/^@@ .*$/m)
  const changes = hunks.join("").split("\n").filter(line => /^[+-]/.test(line))
  const linesWith = (sign: string) => changes.filter(line => line.startsWith(sign)).map(line => line.slice(1))
  return changes.length === 0 ? undefined : { added: linesWith("+"), taken: linesWith("-") }
}

/** The added lines without whole new functions of their own: only what is new too can call one, and a name that stands twice fails the type check. */
function withoutNewFunctions(added: readonly string[]): string[] {
  let isInside = false
  return added.filter(line => {
    const begins = /^(?:export )?(?:async )?function \w+.*\{$/.test(line)
    const isOfOne = isInside || begins
    isInside = isOfOne && line !== "}"
    return !isOfOne && line !== ""
  })
}

/** Whether a change touches nothing but rows of a list. A row that goes counts only where one may take another's place. */
function isOfRows(rows: Rows, path: string, change: LineChange | undefined): boolean {
  const row = rows.of[path]
  if (!row || !change) return false
  return withoutNewFunctions(change.added).every(line => row.test(line) || IMPORT_ROW.test(line)) && change.taken.every(line => rows.mayChange === true && row.test(line))
}

/** Matches a path with `*`, `**`, `?` and `{a,b}`. Paths and patterns use forward slashes. */
export function matches(pattern: string, path: string): boolean {
  return globExpression(pattern).test(path)
}

const expressions = new Map<string, RegExp>()
function globExpression(pattern: string): RegExp {
  let known = expressions.get(pattern)
  if (known) return known
  let source = ""
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index] ?? ""
    if (char === "*" && pattern[index + 1] === "*") {
      // "a/**" takes everything below a, "**/b" any depth above b.
      const slash = pattern[index + 2] === "/"
      source += slash ? "(?:.*/)?" : ".*"
      index += slash ? 2 : 1
    } else if (char === "*") source += "[^/]*"
    else if (char === "?") source += "[^/]"
    else if (char === "{") source += "(?:"
    else if (char === "}") source += ")"
    else if (char === ",") source += "|"
    else source += char.replace(/[.+^$()|[\]\\]/, "\\$&")
  }
  known = new RegExp(`^${source}$`)
  expressions.set(pattern, known)
  return known
}

const anyOf = (patterns: readonly string[], path: string) => patterns.some(pattern => matches(pattern, path))

export const isSpec = (path: string) => /^tests\/(e2e|native|live|video)\/[^/]+\.spec\.ts$/.test(path)
export const isUnit = (path: string) => path.endsWith(".test.ts")
export const projectOf = (spec: string) => spec.split("/")[1] as Project
const isTestSide = (path: string) => path.startsWith("tests/") || isUnit(path)
const lintable = (path: string) => /\.(ts|tsx|js|mjs|cjs)$/.test(path)
/** The live spec that opens every real site. One of them is enough to prove a helper that the fake sites' specs share. */
const LIVE_SITES = "tests/live/sites.spec.ts"
const specPath = (project: Project, name: string) => `tests/${project}/${name}.spec.ts`

/** What stands there for the type check alone, which every selection runs. No test does anything else after a change of it. */
const TYPE_IMPORT = /^import type \{[^{}]*\} from "[^"]+"$/gm

/**
 * Which test files use which other files: by import, or by naming a file of the tests in a string, such as a fixture
 * program that a helper starts. The tests' own helpers and fixtures are the only files read for it.
 */
export class TestGraph {
  /** For each file, the test files that use it directly. */
  readonly #users = new Map<string, Set<string>>()
  readonly files: readonly string[]

  constructor(files: readonly string[], read: (path: string) => string) {
    this.files = files
    const known = new Set(files)
    const tests = files.filter(file => file.startsWith("tests/"))
    // Specs and unit tests are run, never started by name from another test file.
    const named = new Map(tests.filter(file => !isSpec(file) && !isUnit(file)).map(file => [posix.basename(file), file] as const))
    for (const file of files.filter(isTestSide)) {
      if (!/\.(ts|mjs|js|ps1|sh)$/.test(file)) continue
      const text = read(file).replaceAll(TYPE_IMPORT, "")
      const used = new Set<string>()
      for (const [, specifier] of text.matchAll(/(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g)) {
        const target = posix.normalize(posix.join(posix.dirname(file), specifier ?? ""))
        if (known.has(target)) used.add(target)
      }
      // The selection names files as data.
      if (!file.startsWith("tests/affected/")) for (const [, name] of text.matchAll(/["'/\\]([\w.-]+\.(?:mjs|js|ps1|ts|json|sh))["']/g)) {
        const target = named.get(name ?? "")
        if (target !== undefined && target !== file) used.add(target)
      }
      for (const target of used) {
        const users = this.#users.get(target) ?? new Set()
        users.add(file)
        this.#users.set(target, users)
      }
    }
  }

  static load(root: string, files: readonly string[]): TestGraph {
    return new TestGraph(files, path => readFileSync(join(root, path), "utf8"))
  }

  /** Every test file that uses this file, also through other helpers. */
  usersOf(path: string): string[] {
    const found = new Set<string>()
    const next = [path]
    for (let file = next.pop(); file !== undefined; file = next.pop()) {
      for (const user of this.#users.get(file) ?? []) {
        if (found.has(user)) continue
        found.add(user)
        next.push(user)
      }
    }
    return [...found]
  }
}

/**
 * Selects the tests that a change of these paths can affect, for this platform. `fields` answers which top-level fields
 * of a changed manifest differ, or undefined when nobody knows: then the manifest selects everything. `change` answers
 * which lines of a changed file came and went, or undefined when nobody knows. `isGone` answers whether a file was removed.
 */
export function select(
  changed: readonly string[], graph: TestGraph, platform: NodeJS.Platform = process.platform,
  fields: (manifest: string) => readonly string[] | undefined = () => undefined,
  change: (path: string) => LineChange | undefined = () => undefined,
  isGone: (path: string) => boolean = () => false,
  engineOnly = false,
): Selection {
  const all = graph.files
  const everything: string[] = []
  const why = new Map<string, string[]>()
  const related = new Set<string>()
  const units = new Set<string>()
  const lint = new Set<string>()
  const chosen = new Set<string>()
  const ignored: string[] = []
  const whole = new Set<Whole>()
  const add = (test: string, reason: string) => {
    why.set(test, [...why.get(test) ?? [], reason])
    if (isSpec(test)) chosen.add(test)
    else if (isUnit(test)) units.add(test)
  }
  const addSpecs = (project: Project, specs: Specs | undefined, reason: string) => {
    if (specs === undefined) return
    const names = specs === "all" ? all.filter(file => isSpec(file) && projectOf(file) === project) : specs.map(name => specPath(project, name))
    for (const spec of names) add(spec, reason)
  }
  for (const path of changed) {
    // Whoever imported a source file that is gone had to change too, or nothing compiles, and selects its own tests.
    if (/^(apps|packages)\/.+\/src\/.+\.tsx?$/.test(path) && !anyOf(EVERYTHING, path) && isGone(path)) {
      ignored.push(path)
      continue
    }
    if (lintable(path)) lint.add(path)
    if (anyOf(NOTHING, path)) {
      ignored.push(path)
      continue
    }
    const privateLock = engineOnly && changed.includes(LOCK)
    if (privateLock && path === LOCK) {
      for (const entry of MAP) if (anyOf(entry.sources, ENGINE_MANIFEST)) {
        for (const project of PROJECTS) addSpecs(project, entry[project], "Only dependencies of the video engine changed")
      }
      for (const file of all) if (file.startsWith("packages/video-engine/") && isUnit(file)) add(file, "The video engine's dependencies changed")
      continue
    }
    if (anyOf(MANIFESTS, path)) {
      const differ = fields(path)
      if (privateLock && path === ENGINE_MANIFEST && differ?.every(field => [...QUIET_FIELDS, "dependencies", "devDependencies", "optionalDependencies"].includes(field))) continue
      if (differ !== undefined && differ.every(field => QUIET_FIELDS.includes(field))) ignored.push(path)
      else everything.push(`${path} changed ${differ === undefined ? "in a way nobody read" : differ.filter(field => !QUIET_FIELDS.includes(field)).join(", ")}, which installs or loads the program`)
      continue
    }
    if (anyOf(EVERYTHING, path)) {
      everything.push(`${path} installs, compiles or bundles the program`)
      continue
    }
    let selected = false
    if (isSpec(path) || isUnit(path)) {
      add(path, `${path} itself changed`)
      selected = true
    } else if (/\.(ts|tsx|mts|js|mjs)$/.test(path) && !path.startsWith("tests/")) related.add(path)
    for (const entry of MAP) {
      if (!anyOf(entry.sources, path)) continue
      selected = true
      const reason = `${path}: ${entry.why}`
      if (entry.rows && isOfRows(entry.rows, path, change(path))) for (const project of ["e2e", "native"] as const) addSpecs(project, entry.rows[project], `${path}: only rows of its list changed`)
      else for (const project of PROJECTS) addSpecs(project, entry[project], reason)
      for (const unit of entry.unit ?? []) add(unit, reason)
      for (const check of entry.whole ?? []) whole.add(check)
      for (const user of entry.usedLike === undefined ? [] : graph.usersOf(entry.usedLike)) add(user, reason)
    }
    for (const user of graph.usersOf(path)) {
      if (!isSpec(user) && !isUnit(user)) continue
      const isShared = isSpec(user) && projectOf(user) === "live" && !path.startsWith("tests/live/")
      add(isShared ? LIVE_SITES : user, `${path} is used by it`)
      selected = true
    }
    if (!selected) everything.push(`${path} is in no entry of tests/affected/map.ts`)
  }
  if (everything.length > 0) {
    for (const file of all) if (isSpec(file) || isUnit(file)) chosen.add(file)
  }
  const linuxOnly = (spec: string) => spec.endsWith(".linux.spec.ts")
  const windowsOnly = (spec: string) => WINDOWS_ONLY.includes(spec)
  const runsHere = (spec: string) => (platform === "linux" || !linuxOnly(spec)) && (platform === "win32" || !windowsOnly(spec))
  const specs = Object.fromEntries(PROJECTS.map(project => [project, [...chosen].filter(spec => projectOf(spec) === project && runsHere(spec)).sort()])) as Record<Project, string[]>
  const elsewhere = {
    // The container also runs the end-to-end specs on Linux.
    linux: platform === "linux" ? [] : [...chosen].filter(spec => linuxOnly(spec) || ALSO_ON_LINUX.includes(spec) || projectOf(spec) === "e2e" && !windowsOnly(spec)).sort(),
    win32: platform === "win32" ? [] : [...chosen].filter(windowsOnly).sort(),
  }
  if (everything.length > 0) for (const check of ["lint", "units", "list"] as const) whole.add(check)
  return { everything, why, related: [...related].sort(), units: [...units].sort(), lint: [...lint].sort(), specs, elsewhere, ignored, whole: [...whole] }
}

/** The end-to-end specs that run alone, after the others, with one worker. */
export const aloneSpecs = (specs: readonly string[]) => specs.filter(spec => ALONE.some(name => spec === specPath("e2e", name)))

export const ROOT = join(dirname(import.meta.filename), "..", "..")

export function git(...command: string[]): string {
  return execFileSync("git", command, { cwd: ROOT, encoding: "utf8" }).trim()
}

export const lines = (text: string) => text.split("\n").map(line => line.trim()).filter(line => line !== "")

/** New files that Git doesn't ignore. */
export const untracked = () => lines(git("ls-files", "--others", "--exclude-standard"))

/** Every file of the checkout that Git doesn't ignore, new ones included. */
export const repositoryFiles = () => [...lines(git("ls-files")), ...untracked()].filter(file => existsSync(join(ROOT, file)))
