import { readFileSync } from "node:fs"
import { join } from "node:path"

import { describe, expect, test } from "vitest"

import { ALONE, ALSO_ON_LINUX, EVERYTHING, MANIFESTS, MAP, NOTHING, WINDOWS_ONLY } from "./map.ts"
import { changedFields, changedLines, isSpec, isUnit, matches, PROJECTS, repositoryFiles, ROOT, select, TestGraph, type LineChange } from "./select.ts"

const files = repositoryFiles()
const graph = TestGraph.load(ROOT, files)
const specs = files.filter(isSpec)
const anyOf = (patterns: readonly string[], path: string) => patterns.some(pattern => matches(pattern, path))

describe("the map", () => {
  test("names every source file, so a new one can't go untested", () => {
    const testSide = (file: string) => file.startsWith("tests/") || isUnit(file)
    const unnamed = files.filter(file => !testSide(file) && !anyOf([...EVERYTHING, ...MANIFESTS, ...NOTHING, ...MAP.flatMap(entry => entry.sources)], file))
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
      ...MAP.flatMap(entry => entry.unit ?? []), ...WINDOWS_ONLY, ...ALSO_ON_LINUX, ...ALONE.map(name => `tests/e2e/${name}.spec.ts`),
    ]
    expect(named.filter(file => !files.includes(file))).toEqual([])
    const globs = [...EVERYTHING, ...MANIFESTS, ...MAP.flatMap(entry => entry.sources)]
    expect(globs.filter(glob => !files.some(file => matches(glob, file))), "These match no file").toEqual([])
  })
})

/** The specs that may take minutes for each test, because they prove the installer itself. */
const INSTALLS = ["tests/native/install.spec.ts", "tests/native/remove.spec.ts", "tests/native/update.spec.ts"]
/** The longest fixed wait of an end-to-end test. A longer one waits for a state, or cuts the program's limit with `shorten`. */
const LONGEST_WAIT_MS = 1500
/** Waits as long as the fake token lives, whose end is what it proves. */
const WAITS_LONGER = ["tests/e2e/compare.spec.ts"]

describe("the specs stay fast", () => {
  const textOf = (file: string) => readFileSync(join(ROOT, file), "utf8")

  test("only the installer's own specs run it, and the others take a copy of the program with place()", () => {
    const installing = specs.filter(spec => /\b(install\(computer\)|INSTALLER\b)/.test(textOf(spec)))
    expect(installing, "Use place() of tests/native/windows.ts").toEqual(INSTALLS)
  })

  test("no end-to-end test waits a fixed time for something that takes long", () => {
    const waits = (file: string) => [...textOf(file).matchAll(/waitForTimeout\(([\d_]+)\)/g)].map(([, ms = ""]) => Number(ms.replaceAll("_", "")))
    const long = files.filter(file => file.startsWith("tests/e2e/") && !WAITS_LONGER.includes(file) && waits(file).some(ms => ms > LONGEST_WAIT_MS))
    expect(long, "Wait for the state, or use shorten() of tests/e2e/workbench.ts").toEqual([])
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

  test("one live spec for a helper that the fake sites' specs share, and all for the live specs' own", () => {
    expect(select(["tests/e2e/workbench.ts"], graph, "win32").specs.live).toEqual(["tests/live/sites.spec.ts"])
    expect(select(["tests/live/accounts.ts"], graph, "win32").specs.live.length).toBeGreaterThan(3)
  })

  test("no spec for a file of the program of which the tests' helpers use a type alone", () => {
    expect(select(["apps/desktop/src/application/editor/kept-parts.ts"], graph, "win32").specs).toEqual({ e2e: ["tests/e2e/editor.spec.ts"], native: [], live: [], video: [] })
  })

  test("a change of how the window looks starts no installed program and reaches no live site", () => {
    const { everything, specs: { e2e, ...others } } = select(["apps/desktop/src/renderer/theme.css"], graph, "win32")
    expect(e2e).toContain("tests/e2e/layout.spec.ts")
    expect({ everything, ...others }).toEqual({ everything: [], native: [], live: [], video: [] })
  })

  test("a change of the video engine selects its own specs with the real tools, and the editor's", () => {
    const { everything, specs } = select(["packages/video-engine/src/read-recording.ts"], graph, "win32")
    expect(everything).toEqual([])
    expect(specs).toEqual({ e2e: ["tests/e2e/editor.spec.ts"], native: [], live: [], video: ["tests/video/exports.spec.ts", "tests/video/kinds.spec.ts", "tests/video/recordings.spec.ts", "tests/video/scene-files.spec.ts", "tests/video/sounds.spec.ts"] })
  })

  test("a change of what is measured by hand selects no spec", () => {
    const { everything, specs, elsewhere } = select(["packages/video-engine/measure/words.ts", "packages/video-engine/measure/edge-speech.py"], graph, "win32")
    expect({ everything, linux: elsewhere.linux }).toEqual({ everything: [], linux: [] })
    expect(specs).toEqual({ e2e: [], native: [], live: [], video: [] })
  })

  test("a change of shared contracts selects what uses that contract", () => {
    const selection = select(["packages/contracts/src/console-messages.ts"], graph, "win32")
    expect(selection.everything).toEqual([])
    expect(selection.specs.e2e).toContain("tests/e2e/messages.spec.ts")
    expect(selection.specs.e2e).not.toContain("tests/e2e/presence.spec.ts")
    expect(selection.related).toEqual(["packages/contracts/src/console-messages.ts"])
  })

  test.each([["pnpm-lock.yaml"], ["packaging/build.ts"], ["apps/desktop/src/somewhere-new.ts"], ["tests/fixtures/unused.ts"]])(
    "everything for %s", path => {
      const selection = select([path], graph, "win32")
      expect(selection.everything).toHaveLength(1)
      expect(selection.specs.e2e).toHaveLength(specs.filter(spec => spec.startsWith("tests/e2e/")).length)
    })

  test("a change of how the tests run selects only the checks it can change, not every spec", () => {
    const e2e = (...names: string[]) => names.map(name => `tests/e2e/${name}.spec.ts`)
    const playwright = select(["playwright.config.ts", "tests/electron-ready.ts"], graph, "win32")
    expect(playwright.everything).toEqual([])
    expect(playwright.whole).toEqual(["list"])
    expect(playwright.specs).toEqual({ e2e: e2e("start"), native: [], live: [], video: [] })

    const lint = select(["eslint.config.js", "eslint.boundaries.js"], graph, "win32")
    expect(lint.everything).toEqual([])
    expect(lint.whole).toEqual(["lint"])
    expect(lint.units).toEqual(["eslint.config.test.ts"])
    expect(lint.specs).toEqual({ e2e: [], native: [], live: [], video: [] })

    const vitest = select(["vitest.config.ts"], graph, "win32")
    expect(vitest.everything).toEqual([])
    expect(vitest.whole).toEqual(["units"])
    expect(vitest.specs).toEqual({ e2e: [], native: [], live: [], video: [] })

    const container = select(["tests/native/linux/Dockerfile", "tests/native/linux/run.sh", "tests/native/linux/desktop.sh"], graph, "win32")
    expect(container.everything).toEqual([])
    expect(container.specs).toEqual({ e2e: [], native: [], live: [], video: [] })
    expect(container.elsewhere.linux).toEqual(["tests/native/pointer.linux.spec.ts", "tests/native/released.linux.spec.ts"])
  })

  test("the C# compiler selects what runs the programs it makes, not every spec", () => {
    const selection = select(["packaging/csharp.ts"], graph, "win32")
    expect(selection.everything).toEqual([])
    expect(selection.specs.e2e).toContain("tests/e2e/tabs.spec.ts")
    expect(selection.specs.e2e).not.toContain("tests/e2e/start.spec.ts")
    expect(selection.units).toContain("apps/desktop/src/infrastructure/session/windows-link.test.ts")
  })

  test("a manifest selects everything only when what it installs or loads changed", () => {
    const before = JSON.stringify({ name: "w", scripts: { a: "x" }, exports: { "./a": "./a.ts" }, devDependencies: { vitest: "1" } })
    const scripts = JSON.stringify({ name: "w", scripts: { a: "x", b: "y" }, exports: { "./a": "./a.ts", "./b": "./b.ts" }, devDependencies: { vitest: "1" } })
    const installs = JSON.stringify({ name: "w", scripts: { a: "x" }, exports: { "./a": "./a.ts" }, devDependencies: { vitest: "2" } })
    expect(changedFields(before, scripts)).toEqual(["exports", "scripts"])
    expect(changedFields(before, installs)).toEqual(["devDependencies"])
    expect(changedFields(undefined, before)).toBeUndefined()
    expect(changedFields(before, "{ not json")).toBeUndefined()

    const quiet = select(["package.json", "packaging/package.json"], graph, "win32", () => ["scripts", "exports"])
    expect(quiet.everything).toEqual([])
    expect(quiet.why.size).toBe(0)
    expect(quiet.ignored).toEqual(["package.json", "packaging/package.json"])
    expect(select(["package.json"], graph, "win32", () => ["devDependencies"]).everything).toHaveLength(1)
    expect(select(["apps/desktop/package.json"], graph, "win32", () => undefined).everything).toHaveLength(1)
    expect(select(["package.json"], graph, "win32").everything).toHaveLength(1)
  })

  test("the change of the test tools from the release before them selects no spec at all", () => {
    // What d2563a7..80d9ee2 changed besides the program: these alone selected all 3 hours of specs before.
    const tools = [
      "package.json", "packaging/package.json", "eslint.config.js", "vitest.config.ts", "playwright.config.ts", "tests/electron-ready.ts",
      "tests/native/linux/Dockerfile", "tests/native/linux/run.sh", "tests/affected/map.ts", "tests/affected/select.ts", "tests/affected/cli.ts",
    ]
    const selection = select(tools, graph, "win32", () => ["scripts", "exports"])
    expect(selection.everything).toEqual([])
    expect(selection.specs).toEqual({ e2e: ["tests/e2e/start.spec.ts"], native: [], live: [], video: [] })
    expect(selection.elsewhere.linux).toEqual(["tests/e2e/start.spec.ts", "tests/native/released.linux.spec.ts"])
    expect([...selection.whole].sort()).toEqual(["lint", "list", "units"])
  })

  test("a change of the program's core selects no native spec that never starts it", () => {
    const selection = select(["apps/desktop/src/preload/index.ts"], graph, "win32")
    expect(selection.specs.native).toContain("tests/native/tabs.spec.ts")
    expect(selection.specs.native).not.toContain("tests/native/window.spec.ts")
    expect(selection.specs.native).not.toContain("tests/native/login-task.spec.ts")
  })

  describe("a change of nothing but rows of a list", () => {
    const lists = MAP.flatMap(({ why, rows }) => Object.entries(rows?.of ?? {}).map(([path, row]) => ({ path, row, why, mayChange: rows?.mayChange === true })))
    const GATEWAY = "${new URL(gateway).hostname}/studio"
    /** For each list what a change of it once added, and what that selects. */
    const changes: Readonly<Record<string, { readonly added: readonly string[], readonly e2e?: readonly string[], readonly native?: readonly string[] }>> = {
      "packages/contracts/src/workspace.ts": { added: ['  clearFinishedParts: "workbench:clear-finished-parts",', "  /** Removes the finished parts of the member's videos. */", "  clearFinishedParts(): Promise<Result<ToolsState>>"], e2e: ["start"] },
      "apps/desktop/src/presentation/ipc.ts": { added: ["  handle(CHANNEL.clearFinishedParts, nothing, () => offered(videoTools).clearFinishedParts())"], e2e: ["start"] },
      "apps/desktop/src/preload/index.ts": { added: ["  clearFinishedParts: () => ipcRenderer.invoke(CHANNEL.clearFinishedParts),"], e2e: ["start"] },
      "apps/desktop/src/composition/window.ts": { added: ['import { join } from "node:path"', "  editor.follow({ sessions, terminals, questions })"], e2e: ["start"] },
      "packages/products/src/benevox/descriptor.ts": { added: [`      method: [\`${GATEWAY}/method/**\`, \`${GATEWAY}/insights/*/apply\`],`, "      looks: [", `        \`${GATEWAY}/looks/*/decide\`,`, "      ],"], e2e: ["page", "start"] },
      "packages/contracts/src/index.ts": { added: ['export * from "./editor-files.ts"'], e2e: ["start"] },
      "apps/desktop/src/infrastructure/schemes.ts": { added: ['import { PROGRAM_SCHEME } from "./editor/closed-window.ts"', "    // No page reads it.", "    { scheme: PROGRAM_SCHEME, privileges: { standard: true, secure: true } },"], e2e: ["start"] },
      "packages/products/src/member-only.ts": { added: ['  fonts: "say that a font may be used",', "    // Each product says these itself.", "    fonts: [],"], e2e: ["page"] },
      "apps/desktop/src/presentation/bridge.ts": {
        added: [
          'const VIDEO_INSTRUCTION = "They take ids only: no tool adds a file."', "  type LookInput, type PageStep as ContractStep, type PhotographInput,", "  photograph(input: PhotographInput, signal: AbortSignal): Promise<Result<PagePhoto>>",
          "    [VIDEO_ACTION.photograph, checked(videoInputSchema[VIDEO_ACTION.photograph], true,", '      "Takes pictures of a public page.",', "      async (input, signal) => photographed(await videos.photograph(input, signal)))],",
          "  sceneFiles(input: GetSceneFilesInput | CutOutInput, signal: AbortSignal): Promise<Result<object>>",
          '    server.setRequestHandler("tools/call", ({ params: { name, arguments: args = {} } }, { mcpReq: { signal, _meta, notify } }) =>',
          "      videoProgress(this.#videoTools.get(name), args, signal, _meta?.progressToken, notify) ??",
          "    [VIDEO_ACTION.see, onVideos(videoInputSchema[VIDEO_ACTION.see], false,", "      async (input, signal) => inspected(await videos.inspect({ action: VIDEO_ACTION.see, input }, signal)))],",
          "function photographed(result: Result<PagePhoto>): CallToolResult {", "  if (!result.ok) return refused(result.error.reason)", "  return json(result.value)", "}", "",
        ], e2e: ["page"],
      },
      "apps/desktop/src/composition/session-server.ts": { added: ["    photograph: (input, signal) => tools.photograph(input, page, signal),"], e2e: ["page"] },
      "packaging/package.ts": { added: ["  await listPersonTools(desktop, signing.releaseKey, currentChannel.released, os, arch)"], native: ["install"] },
      "packaging/remove.ts": { added: [" * play, the files of looks, and the sample.", 'const VIDEO_FOLDERS = ["tools", "looks"]'], native: ["remove"] },
    }
    const behind = ["apps/desktop/src/application/editor/video-tools-row.ts", "apps/desktop/src/renderer/video-editing-row.tsx", "apps/desktop/src/composition/editor.ts"]
    const selected = (changed: readonly string[], lines: Readonly<Record<string, LineChange>>) => select(changed, graph, "win32", undefined, path => lines[path])
    const addedTo = (path: string): Readonly<Record<string, LineChange>> => ({ [path]: { added: changes[path]?.added ?? [], taken: [] } })
    test("progress for a video tool is local, a change to the shared dispatch still selects the other tools", () => {
      const path = "apps/desktop/src/presentation/bridge.ts"
      const taken = ['    server.setRequestHandler("tools/call", ({ params: { name, arguments: args = {} } }, { mcpReq: { signal } }) =>']
      const added = changes[path]?.added ?? []
      expect(selected([path], { [path]: { added, taken } }).specs.live).toEqual([])
      const dispatch = [...added, "      this.#tools.get(name)?.run(args, signal)"]
      expect(selected([path], { [path]: { added: dispatch, taken } }).specs.live).toContain("tests/live/agents.spec.ts")
    })
    const specsNamed = (project: string, names: readonly string[] = []) => names.map(name => `tests/${project}/${name}.spec.ts`)

    test("is named here for every list of the map", () => {
      expect(lists.map(({ path }) => path).toSorted()).toEqual(Object.keys(changes).toSorted())
    })

    test.each(lists)("selects what a row of $path can break, and all of its entry with any other change", ({ path, mayChange }) => {
      const { e2e, native, added = [] } = changes[path] ?? {}
      const ofRows = { e2e: specsNamed("e2e", e2e), native: specsNamed("native", native), live: [], video: [] }
      const whole = select([path], graph, "win32").specs
      expect(selected([path], addedTo(path))).toMatchObject({ everything: [], specs: ofRows })
      expect(whole.e2e.length + whole.native.length).toBeGreaterThan(ofRows.e2e.length + ofRows.native.length)

      // One row in another's place, a statement inside a function, and a diff that nobody could read.
      expect(selected([path], { [path]: { added, taken: added.slice(0, 1) } }).specs).toEqual(mayChange ? ofRows : whole)
      for (const lines of [{ [path]: { added: [...added, "    return undefined"], taken: [] } }, { [path]: { added, taken: ["    return undefined"] } }, {}]) expect(selected([path], lines).specs).toEqual(whole)
    })

    test("selects the specs of the files behind the row beside its own", () => {
      const path = "apps/desktop/src/presentation/ipc.ts"
      expect(selected([path, ...behind], addedTo(path)).specs).toMatchObject({ e2e: ["tests/e2e/editor.spec.ts", "tests/e2e/start.spec.ts"], native: [], live: [] })
    })

    test("is known by a diff without context", () => {
      const head = "diff --git a/list.ts b/list.ts\nindex 1..2 100644\n--- a/list.ts\n+++ b/list.ts\n"
      expect(changedLines(`${head}@@ -4,0 +5,2 @@ export const LIST = {\n+  one: 1,\n+  two: 2,\n@@ -9,0 +12 @@\n+++ three\n`)).toEqual({ added: ["  one: 1,", "  two: 2,", "++ three"], taken: [] })
      expect(changedLines(`${head}@@ -4 +4 @@\n-  one: 1,\n+  one: 2,\n`)).toEqual({ added: ["  one: 2,"], taken: ["  one: 1,"] })
      expect(changedLines("")).toBeUndefined()
    })

    test.each(lists)("$path still has rows of the form that the map names", ({ path, row }) => {
      expect(readFileSync(join(ROOT, path), "utf8").split(/\r?\n/).some(line => row.test(line))).toBe(true)
    })
  })

  test("nothing for a document", () => {
    const selection = select([".docs/wiki/system-wide/testing.md", "README.md", "LICENSE", "THIRD_PARTY_NOTICES.md"], graph, "win32")
    expect(selection.why.size + selection.everything.length + selection.related.length).toBe(0)
  })

  test("nothing for a source file that was removed, and everything for a script or a test's helper that was", () => {
    const without = (path: string) => select([path], graph, "win32", undefined, undefined, gone => gone === path)
    const source = without("apps/desktop/src/infrastructure/editor/was-here.ts")
    expect(source.why.size + source.everything.length + source.related.length + source.lint.length).toBe(0)
    for (const path of ["packaging/was-here.ts", "tests/fixtures/was-here.ts"]) expect(without(path).everything).toHaveLength(1)
  })

  test("the specs of each platform on that platform only", () => {
    const changed = ["apps/desktop/src/infrastructure/login-registration.ts"]
    const windows = select(changed, graph, "win32")
    expect(windows.specs.native).toEqual(expect.arrayContaining(["tests/native/presence.spec.ts", "tests/native/update.spec.ts"]))
    expect(windows.specs.native).not.toContain("tests/native/presence.linux.spec.ts")
    expect(windows.elsewhere.linux).toEqual(expect.arrayContaining(["tests/native/presence.linux.spec.ts", ...ALSO_ON_LINUX]))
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
