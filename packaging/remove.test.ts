import { expect, test } from "vitest"

import { currentChannel } from "./channel.ts"
import { linuxBeforeRemove, removeFromMac, windowsInstallerHooks } from "./remove.ts"

function mac(unloadCode: number) {
  const done: string[] = []
  return {
    done,
    system: {
      home: "/Users/member",
      bundle: "/Applications/Workbench Test.app",
      unload: (label: string) => { done.push(`unload ${label}`); return Promise.resolve(unloadCode) },
      removeFile: (file: string) => { done.push(`remove ${file}`); return Promise.resolve() },
      trash: (file: string) => { done.push(`trash ${file}`); return Promise.resolve() },
    },
  }
}

test.each([0, 3])("macOS removes the startup entry before the app (launchctl %i)", async code => {
  const { done, system } = mac(code)
  await removeFromMac(currentChannel, system)
  expect(done).toEqual([
    "unload com.kyiaku.workbench.test.helper",
    "remove /Users/member/Library/LaunchAgents/com.kyiaku.workbench.test.helper.plist",
    "trash /Applications/Workbench Test.app",
  ])
})

test("macOS keeps the app when its helper can't be stopped", async () => {
  const { done, system } = mac(5)
  await expect(removeFromMac(currentChannel, system)).rejects.toThrow("couldn't be stopped")
  expect(done).toHaveLength(1)
})

test("every system removes only this channel's entry, and never during an update", () => {
  const { startupEntry } = currentChannel
  const windows = windowsInstallerHooks(currentChannel)
  expect(windows).toContain("${ifNot} ${isUpdated}")
  expect(windows).toContain(`/Delete /TN "${startupEntry}" /F`)
  expect(windows).toContain(`/End /TN "${startupEntry}"`)
  const linux = linuxBeforeRemove(currentChannel)
  expect(linux).toContain("remove | 0) ;;")
  expect(linux).toContain(`.config/autostart/${startupEntry}.desktop`)
  expect(linux).toContain("/opt/Workbench Test/workbench-test")
})
