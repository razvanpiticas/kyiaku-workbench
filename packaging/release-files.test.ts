import { expect, test } from "vitest"

import { CHANNELS } from "./channel.ts"
import { fileStem } from "./release-files.ts"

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
