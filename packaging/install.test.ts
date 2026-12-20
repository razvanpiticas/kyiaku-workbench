import { execFile } from "node:child_process"
import { access, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"

import { expect, test } from "vitest"

import { currentChannel } from "./channel.ts"
import { currentLayout } from "./install.ts"
import { linuxAppArmorProfile, linuxLayout } from "./linux/install.ts"
import { macLayout } from "./macos/install.ts"
import { windowsLayout } from "./windows/install.ts"

test("Windows keeps versions inside the folder its uninstaller deletes", () => {
  const layout = windowsLayout(currentChannel, "C:\\Windows")
  const versions = layout.versions("C:\\Users\\a b\\AppData\\Local\\Programs\\Workbench Test\\Workbench Test.exe")
  expect(versions).toBe("C:\\Users\\a b\\AppData\\Local\\Programs\\Workbench Test\\versions")
  expect(layout.program(`${versions}\\0.2.0`)).toBe(`${versions}\\0.2.0\\Workbench Test.exe`)
  expect(layout.unpack("a.zip")).toEqual({ file: "C:\\Windows\\System32\\tar.exe", args: ["-xf", "a.zip"] })
})

test.each(["Jose", "Ștefan", "O'Brien", "名前"])("this system's own command unpacks an update inside the home folder of %s", async member => {
  const root = await mkdtemp(join(tmpdir(), "workbench-unpack-"))
  try {
    const folder = join(root, member)
    const source = join(root, "release")
    await mkdir(folder)
    await mkdir(source)
    await writeFile(join(source, "program"), "")
    const layout = currentLayout(currentChannel)
    const archive = `download.${layout.archive}`
    const { file, args } = layout.unpack(archive)
    // Linux releases have one folder around everything.
    const content = layout.archive === "zip" ? ["-C", "release", "program"] : ["release"]
    await promisify(execFile)(process.platform === "win32" ? file : "/usr/bin/tar", ["-a", "-cf", archive, ...content], { cwd: root })
    await rename(join(root, archive), join(folder, archive))
    await promisify(execFile)(file, args, { cwd: folder })
    await access(join(folder, "program"))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("Linux keeps versions in the member's home, under the path its AppArmor profile names", () => {
  const layout = linuxLayout(currentChannel, "/home/member")
  const program = layout.program(`${layout.versions("/opt/Workbench Test/workbench-test")}/0.2.0`)
  expect(program).toBe("/home/member/.local/share/workbench-test/versions/0.2.0/workbench-test")
  const profiles = linuxAppArmorProfile(currentChannel)
  expect(profiles).toContain("profile \"workbench-test\" \"/opt/Workbench Test/workbench-test\" ")
  expect(profiles).toContain("profile \"workbench-test-updates\" \"@{HOME}/.local/share/workbench-test/versions/*/workbench-test\" ")
})

test("macOS keeps whole bundles apart from the app data", () => {
  const layout = macLayout(currentChannel, "/Users/member")
  const versions = layout.versions("/Applications/Workbench Test.app/Contents/MacOS/Workbench Test")
  expect(versions).toBe("/Users/member/Library/Application Support/com.kyiaku.workbench.test/versions")
  expect(layout.program(`${versions}/0.2.0`)).toBe(`${versions}/0.2.0/Workbench Test.app/Contents/MacOS/Workbench Test`)
})
