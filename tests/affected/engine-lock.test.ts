import { expect, test } from "vitest"

import { ENGINE_MANIFEST, LOCK, onlyEngineChanged } from "./engine-lock.ts"
import { repositoryFiles, ROOT, select, TestGraph } from "./select.ts"

const before = `lockfileVersion: '9.0'

settings:
  autoInstallPeers: true

importers:

  .:
    dependencies:
      zod:
        specifier: 4.6.7
        version: 4.6.7

  packages/video-engine:
    dependencies:
      zod:
        specifier: 4.6.7
        version: 4.6.7

packages:

  zod@4.6.7:
    resolution: {integrity: one}

snapshots:

  zod@4.6.7: {}`

const after = before
  .replace("\npackages:\n", "      stretch:\n        specifier: 1.3.2\n        version: 1.3.2\n\npackages:\n")
  .replace("packages:\n", "packages:\n\n  stretch@1.3.2:\n    resolution: {integrity: two}\n\n  extra@1.0.0:\n    resolution: {integrity: three}\n")
  .replace("snapshots:\n", "snapshots:\n\n  stretch@1.3.2:\n    dependencies:\n      extra: 1.0.0\n\n  extra@1.0.0: {}\n")

test("a private dependency, including what only it reaches, selects the video engine", () => {
  expect(onlyEngineChanged(before, after)).toBe(true)
  expect(onlyEngineChanged(after, before)).toBe(true)
  expect(onlyEngineChanged(after, after.replace("integrity: three", "integrity: four"))).toBe(true)
  const graph = TestGraph.load(ROOT, repositoryFiles())
  const chosen = select([ENGINE_MANIFEST, LOCK], graph, "win32", () => ["dependencies"], undefined, undefined, true)
  expect(chosen.everything).toEqual([])
  expect(chosen.specs.video).toContain("tests/video/scene-files.spec.ts")
  expect(chosen.specs.native).toEqual([])
  expect(chosen.specs.live).toEqual([])
  expect(chosen.specs.e2e).toEqual(["tests/e2e/editor.spec.ts"])
  expect(chosen.units).toContain("packages/video-engine/src/sound-speed.test.ts")
  expect(select([ENGINE_MANIFEST, LOCK], graph, "win32", () => ["type"], undefined, undefined, true).everything).toHaveLength(1)
})

test("settings, shared packages, other importers, unfamiliar lockfiles and absent files keep the full selection", () => {
  for (const other of [
    after.replace("autoInstallPeers: true", "autoInstallPeers: false"),
    after.replace("integrity: one", "integrity: four"),
    after.replace("  .:", "  apps/helper:"),
    after.replace("9.0", "10.0"),
    undefined,
  ]) expect(onlyEngineChanged(before, other)).toBe(false)
  const shared = after.replace("  .:\n    dependencies:", "  .:\n    dependencies:\n      extra:\n        specifier: 1.0.0\n        version: 1.0.0")
  expect(onlyEngineChanged(shared, shared.replace("integrity: three", "integrity: four"))).toBe(false)
})
