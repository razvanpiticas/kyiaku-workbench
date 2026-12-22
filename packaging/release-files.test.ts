import { expect, test } from "vitest"

import { CHANNELS } from "./channel.ts"
import { fileStem, RELEASE_KEY_FILE, releaseFiles } from "./release-files.ts"

test.each([
  ["win32", "x64", "workbench-win-x64"],
  ["win32", "arm64", "workbench-win-arm64"],
  ["linux", "x64", "workbench-linux-x64"],
  ["linux", "arm64", "workbench-linux-arm64"],
  ["darwin", "arm64", "workbench-mac-arm64"],
] as const)("a production build for %s %s starts its files with %s", (os, arch, stem) => {
  expect(fileStem(CHANNELS.production, os, arch)).toBe(stem)
})

test("each channel's files start with its own command", () => {
  expect(fileStem(CHANNELS.test, "linux", "x64")).toBe("workbench-test-linux-x64")
})

test("a production release holds the 23 files members and the updater download", () => {
  expect(releaseFiles(CHANNELS.production)).toEqual([
    "workbench-win-x64.exe", "workbench-win-arm64.exe", "workbench-linux-x64.deb", "workbench-linux-arm64.deb", "workbench-linux-x64.rpm", "workbench-linux-arm64.rpm",
    "workbench-win-x64.zip", "workbench-win-arm64.zip", "workbench-linux-x64.tar.gz", "workbench-linux-arm64.tar.gz",
    "workbench-win32-x64.json", "workbench-win32-arm64.json", "workbench-linux-x64.json", "workbench-linux-arm64.json",
    "workbench-linux-x64.deb.asc", "workbench-linux-x64.rpm.asc", "workbench-linux-x64.tar.gz.asc", "workbench-linux-x64.json.asc",
    "workbench-linux-arm64.deb.asc", "workbench-linux-arm64.rpm.asc", "workbench-linux-arm64.tar.gz.asc", "workbench-linux-arm64.json.asc",
    RELEASE_KEY_FILE,
  ])
})

test("a dev release holds the same files with the dev command's prefix, and the same release key", () => {
  const production = releaseFiles(CHANNELS.production)
  const dev = releaseFiles(CHANNELS.dev)
  expect(dev).toEqual(production.map(file => file === RELEASE_KEY_FILE ? file : file.replace(/^workbench-/, "workbench-dev-")))
  expect(dev).toContain("workbench-dev-win-x64.exe")
  expect(dev).toContain("workbench-dev-win32-x64.json")
  expect(RELEASE_KEY_FILE).toBe("workbench-release-key.asc")
})

test("no two files of a release, and no file of two channels but the key, share a name", () => {
  const lists = [CHANNELS.production, CHANNELS.dev, CHANNELS.test].map(releaseFiles)
  for (const files of lists) expect(new Set(files).size).toBe(files.length)
  const [production = [], ...others] = lists
  expect(production.filter(file => others.some(files => files.includes(file)))).toEqual([RELEASE_KEY_FILE])
})
