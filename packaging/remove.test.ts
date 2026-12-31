import { expect, test } from "vitest"

import { CHANNELS, currentChannel } from "./channel.ts"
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
      stopHelper: () => { done.push("stop helper"); return Promise.resolve() },
      removeFolder: (folder: string) => { done.push(`remove ${folder}`); return Promise.resolve() },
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
    "stop helper",
    "remove /Users/member/Library/Application Support/com.kyiaku.workbench.test",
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
  // Every version in the installed folder brings the same helper.
  expect(windows).toContain("StartsWith('$INSTDIR\\'")
  expect(windows).toContain("-like '* --helper *'")
  expect(windows).toContain("-match ' --background( |$$)'")
  // The folder's own name may hold an apostrophe, and it is the installed folder again afterwards.
  expect(windows).toContain("${WordReplace} \"$INSTDIR\" \"'\" \"''\" \"+\" $INSTDIR")
  expect(windows).toContain("StrCpy $INSTDIR $installedFolder")
  const linux = linuxBeforeRemove(currentChannel)
  expect(linux).toContain("remove | 0) ;;")
  expect(linux).toContain(`.config/autostart/${startupEntry}.desktop`)
  expect(linux).toContain("/opt/Workbench Test/workbench-test")
  expect(linux).toContain("/.local/share/workbench-test/versions/")
  expect(windows).toContain('DeleteRegKey HKCU "Software\\Classes\\kyiaku-workbench-test"')
  // What the video editor downloaded goes along. The settings beside it stay, and the pictures that were pasted.
  for (const script of [windows, linux]) expect(script).not.toMatch(/video[\\/](pasted|made)/)
  for (const folder of ["tools", "cache", "sample", "exports", "parts", "looks", "person"]) expect(windows).toContain(`RMDir /r "$APPDATA\\Workbench Test\\video\\${folder}"`)
  expect(linux).toContain('for own in ".local/share/workbench-test" ".config/Workbench Test/video/tools" ".config/Workbench Test/video/cache" ".config/Workbench Test/video/sample" ".config/Workbench Test/video/exports" ".config/Workbench Test/video/parts" ".config/Workbench Test/video/looks" ".config/Workbench Test/video/person"; do')
  expect(linux).toContain('"/opt/Workbench Test/workbench-test "*"--background "*')
})

test("Workbench Dev's hooks name only its own folder, data and entry, never the production ones", () => {
  const { dev, production } = CHANNELS
  const windows = windowsInstallerHooks(dev)
  expect(windows).toContain(`/Delete /TN "${dev.startupEntry}" /F`)
  expect(windows).not.toContain(`"${production.startupEntry}"`)
  const linux = linuxBeforeRemove(dev)
  expect(linux).toContain(`.config/autostart/${dev.startupEntry}.desktop`)
  expect(linux).toContain("/opt/Workbench Dev/workbench-dev")
  expect(linux).toContain("/.local/share/workbench-dev/versions/")
  expect(linux).not.toContain(`${production.startupEntry}.desktop`)
  expect(linux).not.toContain("/opt/Workbench/")
  expect(linux).not.toContain(".local/share/workbench/")
  expect(linux).not.toContain(".config/Workbench/")
})
