import { describe, expect, test } from "vitest"

import { ALONE, EVERYTHING, MAP, NOTHING, WINDOWS_ONLY } from "./map.ts"
import { isSpec, isUnit, matches, PROJECTS, repositoryFiles, ROOT, select, TestGraph } from "./select.ts"

const files = repositoryFiles()
const graph = TestGraph.load(ROOT, files)
const specs = files.filter(isSpec)
const anyOf = (patterns: readonly string[], path: string) => patterns.some(pattern => matches(pattern, path))

describe("the map", () => {
  test("names every source file, so a new one can't go untested", () => {
    const testSide = (file: string) => file.startsWith("tests/") || isUnit(file)
    const unnamed = files.filter(file => !testSide(file) && !anyOf([...EVERYTHING, ...NOTHING, ...MAP.flatMap(entry => entry.sources)], file))
    expect(unnamed, "Add these to tests/affected/map.ts").toEqual([])
  })

  test("knows what uses each helper and fixture of the tests", () => {
    const helpers = files.filter(file => file.startsWith("tests/") && !isSpec(file) && !isUnit(file))
    const unknown = helpers.filter(file => !anyOf([...EVERYTHING, ...MAP.flatMap(entry => entry.sources)], file) && graph.usersOf(file).length === 0)
    expect(unknown, "No test names these: map them in tests/affected/map.ts").toEqual([])
  })

  test("selects every spec through some source file", () => {
    const reached = new Set(MAP.flatMap(entry => PROJECTS.flatMap(project => {
      const named = entry[project]
      if (named === undefined) return []
      return named === "all" ? specs.filter(spec => spec.startsWith(`tests/${project}/`)) : named.map(name => `tests/${project}/${name}.spec.ts`)
    })))
    expect(specs.filter(spec => !reached.has(spec)), "Map the source these specs exercise in tests/affected/map.ts").toEqual([])
  })

  test("names only files that exist", () => {
    const named = [
      ...MAP.flatMap(entry => PROJECTS.flatMap(project => {
        const listed = entry[project]
        return listed === undefined || listed === "all" ? [] : listed.map(name => `tests/${project}/${name}.spec.ts`)
      })),
      ...MAP.flatMap(entry => entry.unit ?? []), ...WINDOWS_ONLY, ...ALONE.map(name => `tests/e2e/${name}.spec.ts`),
    ]
    expect(named.filter(file => !files.includes(file))).toEqual([])
    const globs = [...EVERYTHING, ...MAP.flatMap(entry => entry.sources)]
    expect(globs.filter(glob => !files.some(file => matches(glob, file))), "These match no file").toEqual([])
  })
})

describe("a change selects", () => {
  test("only the specs of its own map entry, and the unit tests that import it", () => {
    const selection = select(["apps/desktop/src/renderer/text-sizes.tsx"], graph, "win32")
    expect(selection.everything).toEqual([])
    expect(selection.specs.e2e).toEqual(["focus", "layout", "messages", "pointer", "together"].map(name => `tests/e2e/${name}.spec.ts`))
    expect(selection.specs.native).toEqual([])
    expect(selection.elsewhere.linux).toContain("tests/native/pointer.linux.spec.ts")
    expect(selection.related).toEqual(["apps/desktop/src/renderer/text-sizes.tsx"])
  })

  test("a changed spec selects itself, and a changed unit test itself", () => {
    const selection = select(["tests/e2e/marks.spec.ts", "packages/products/src/next-time.test.ts"], graph, "win32")
    expect(selection.specs.e2e).toEqual(["tests/e2e/marks.spec.ts"])
    expect(selection.units).toEqual(["packages/products/src/next-time.test.ts"])
  })

  test("a changed helper or fixture selects every spec that uses it, also through another helper and by its file name", () => {
    expect(select(["tests/e2e/line.ts"], graph, "win32").specs.e2e).toEqual(
      ["focus", "marks", "messages", "metrics", "together"].map(name => `tests/e2e/${name}.spec.ts`))
    const agent = select(["tests/fixtures/fake-agent.mjs"], graph, "win32")
    expect(agent.specs.e2e).toContain("tests/e2e/tabs.spec.ts")
    expect(agent.specs.native).toContain("tests/native/agents.spec.ts")
    expect(agent.units).toContain("tests/contracts/agents.test.ts")
    expect(select(["tests/native/window.ps1"], graph, "win32").specs.native).toContain("tests/native/window.spec.ts")
  })

  test("a change of shared contracts selects what uses that contract", () => {
    const selection = select(["packages/contracts/src/console-messages.ts"], graph, "win32")
    expect(selection.everything).toEqual([])
    expect(selection.specs.e2e).toContain("tests/e2e/messages.spec.ts")
    expect(selection.specs.e2e).not.toContain("tests/e2e/presence.spec.ts")
    expect(selection.related).toEqual(["packages/contracts/src/console-messages.ts"])
  })

  test.each([["pnpm-lock.yaml"], ["playwright.config.ts"], ["packaging/build.ts"], ["apps/desktop/src/somewhere-new.ts"], ["tests/fixtures/unused.ts"]])(
    "everything for %s", path => {
      const selection = select([path], graph, "win32")
      expect(selection.everything).toHaveLength(1)
      expect(selection.specs.e2e).toHaveLength(specs.filter(spec => spec.startsWith("tests/e2e/")).length)
    })

  test("nothing for a document", () => {
    const selection = select([".docs/wiki/system-wide/testing.md", "README.md"], graph, "win32")
    expect(selection.why.size + selection.everything.length + selection.related.length).toBe(0)
  })

  test("the specs of each platform on that platform only", () => {
    const changed = ["apps/desktop/src/infrastructure/login-registration.ts"]
    const windows = select(changed, graph, "win32")
    expect(windows.specs.native).toEqual(expect.arrayContaining(["tests/native/presence.spec.ts", "tests/native/update.spec.ts"]))
    expect(windows.specs.native).not.toContain("tests/native/presence.linux.spec.ts")
    expect(windows.elsewhere.linux).toContain("tests/native/presence.linux.spec.ts")
    const linux = select(changed, graph, "linux")
    expect(linux.specs.native).toEqual(expect.arrayContaining(["tests/native/presence.linux.spec.ts", "tests/native/update.spec.ts"]))
    expect(linux.specs.native).not.toContain("tests/native/presence.spec.ts")
    expect(linux.elsewhere.win32).toContain("tests/native/presence.spec.ts")
    expect(select(["apps/desktop/src/renderer/routines.tsx"], graph, "linux").specs.e2e).not.toContain("tests/e2e/pointer.spec.ts")
  })
})

test("globs take *, ** and {a,b}", () => {
  expect(matches("apps/**", "apps/desktop/src/main.ts")).toBe(true)
  expect(matches("apps/*/package.json", "apps/desktop/package.json")).toBe(true)
  expect(matches("apps/*/package.json", "apps/desktop/src/package.json")).toBe(false)
  expect(matches("*.md", "README.md")).toBe(true)
  expect(matches("*.md", ".docs/a.md")).toBe(false)
  expect(matches("src/{a,b}.ts", "src/b.ts")).toBe(true)
  expect(matches("src/{a,b}.ts", "src/c.ts")).toBe(false)
  expect(matches("a/**/b.ts", "a/b.ts")).toBe(true)
  expect(matches("a/**/b.ts", "a/x/y/b.ts")).toBe(true)
})
