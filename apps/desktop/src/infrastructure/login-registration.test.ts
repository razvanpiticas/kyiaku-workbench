import { expect, test } from "vitest"

import { linuxAutostart, macLaunchAgent, windowsTask, type LoginEntry } from "./login-registration.ts"

const entry: LoginEntry = {
  name: "com.kyiaku.workbench.test.helper",
  label: "Workbench Test background routines",
  file: "/opt/Workbench Test/workbench-test",
  args: ["--helper", "run", "--user-data-dir=/home/member/.config/Workbench Test"],
  launchArgs: [],
  folder: "/unused",
}

test("the Windows task belongs to one member and keeps running", () => {
  const task = windowsTask({
    ...entry, label: "R&D", file: "C:\\Users\\Ana & Co\\Workbench Test.exe", args: ["--helper", "run", "--user-data-dir=C:\\Users\\Ana & Co\\Workbench Test\\"],
  }, "S-1-5-21-1")
  expect(task.match(/<UserId>S-1-5-21-1<\/UserId>/g)).toHaveLength(2)
  for (const part of [
    "<LogonTrigger>", "<RunLevel>LeastPrivilege</RunLevel>", "<LogonType>InteractiveToken</LogonType>", "<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>",
    "<StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>", "<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>",
    "<Command>C:\\Users\\Ana &amp; Co\\Workbench Test.exe</Command>",
    "<Arguments>--helper run &quot;--user-data-dir=C:\\Users\\Ana &amp; Co\\Workbench Test\\\\&quot;</Arguments>",
    "<Description>R&amp;D</Description>",
  ]) expect(task).toContain(part)
})

test("the Linux entry quotes its command the way desktops read it", () => {
  const file = linuxAutostart(entry)
  expect(file).toContain("\nExec=\"/opt/Workbench Test/workbench-test\" \"--helper\" \"run\" \"--user-data-dir=/home/member/.config/Workbench Test\"\n")
  expect(file).toContain("\nTryExec=/opt/Workbench Test/workbench-test\n")
  expect(linuxAutostart({ ...entry, args: ["100% \"$HOME\" \\"] })).toContain("\"100%% \\\\\"\\\\$HOME\\\\\" \\\\\\\\\"")
})

test("the macOS agent starts when it is loaded", () => {
  const plist = macLaunchAgent({ ...entry, args: ["--helper", "run", "a<b"] })
  expect(plist).toContain("<key>Label</key><string>com.kyiaku.workbench.test.helper</string>")
  expect(plist).toContain("<array><string>/opt/Workbench Test/workbench-test</string><string>--helper</string><string>run</string><string>a&lt;b</string></array>")
  expect(plist).toContain("<key>RunAtLoad</key><true/>")
})
