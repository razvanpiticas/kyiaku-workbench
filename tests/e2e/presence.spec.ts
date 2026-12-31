import { existsSync } from "node:fs"
import { readdir, stat, writeFile } from "node:fs/promises"
import { hostname } from "node:os"
import { join } from "node:path"

import type { DeviceEvent, RoutinesEvent } from "@workbench/contracts"

import { Startup } from "../fixtures/startup.ts"
import { CHECK_IN, consent, helper, openProduct, openRoutines, turnOn } from "./routines.ts"
import { DECLARED_VERSION, expect, expectToFit, leave, resize, row, test as base } from "./workbench.ts"

const shot = (name: string) => `artifacts/screens/routines-${name}.png`

/** Entries and helpers of a test are real. They carry its own data folder in their name and go when it ends. */
const test = base.extend<{ startup: Startup }>({
  startup: [async ({ computer }, use) => {
    const startup = new Startup(computer)
    await use(startup)
    await startup.clear()
  }, { auto: true }],
})

test("#34 the member turns the helper on in Settings, and only that starts", async ({ computer, start, startup }) => {
  await computer.install("claude", { version: "2.1.352", signedIn: true })
  await computer.install("codex", { version: "0.179.0", signedIn: true })
  const { window } = await start()
  await openRoutines(window)
  await expect(window.locator(".computer")).toContainText(hostname())
  await expect(helper(window)).toContainText(/Disabled.*Unavailable.*Last check-in.*Never/)
  await expect(window.getByText("Sign in to Mentat to see its routines.")).toBeVisible()
  await window.screenshot({ path: shot("off") })

  await window.getByRole("button", { name: "Settings" }).click()
  const routines = row(window, "background-routines")
  await expect(routines).toContainText(new RegExp(`${DECLARED_VERSION}.*Installed`))
  await routines.getByRole("button", { name: "Enable" }).click()
  await window.screenshot({ path: shot("consent-settings") })
  await routines.getByRole("button", { name: "Cancel" }).click()
  await expect(routines.getByRole("button", { name: "Enable" })).toBeFocused()
  expect(await startup.entries()).toEqual([])
  expect(await startup.helpers()).toEqual([])

  await routines.getByRole("button", { name: "Enable" }).click()
  await consent(window)
  await expect(routines).toContainText(new RegExp(`${DECLARED_VERSION}.*Ready`), { timeout: 30_000 })
  await expect(routines.getByRole("button", { name: "Test" })).toBeVisible()
  await window.screenshot({ path: shot("ready-settings") })
  await routines.getByRole("button", { name: "Test" }).click()
  await expect(routines).toContainText("Testing…")
  await expect(routines).toContainText(new RegExp(`${DECLARED_VERSION}.*Ready`))

  expect(await startup.helpers()).toHaveLength(1)
  const entries = await startup.entries()
  expect(entries).toEqual([{ name: expect.stringContaining("com.kyiaku.workbench.test.helper.source-"), command: expect.stringMatching(/--helper"? "?run/) }])
  expect(await computer.settings()).toMatchObject({ enabled: true })

  await openRoutines(window)
  await expect(helper(window)).toContainText(/Enabled.*Available/)
  await expect(helper(window)).toContainText(CHECK_IN)
  await expect(window.getByText("Sign in to Mentat to see its routines.")).toBeVisible()
  await window.screenshot({ path: shot("on") })
  // Neither agent was asked anything but read-only questions.
  expect(new Set([...await computer.calls("claude"), ...await computer.calls("codex")])).toEqual(new Set([
    "claude --version", "claude auth status --json", "claude plugin list --json", "claude mcp get treg",
    "codex --version", "codex login status", "codex app-server", "codex app-server initialize", "codex app-server initialized", "codex app-server account/read",
  ]))
})

test("#34 asking twice starts one helper", async ({ start, startup }) => {
  const { window } = await start()
  await openRoutines(window)
  const results = await window.evaluate(() => Promise.all([
    self.workbench.helper("enable"), self.workbench.helper("enable"),
    self.workbench.setup({ profile: { agent: "codex", profileId: "default" }, tool: "background-routines", action: "enable", operationId: crypto.randomUUID() }),
  ]))
  expect(results.map(({ ok }) => ok)).toEqual([true, true, true])
  expect(await startup.helpers()).toHaveLength(1)
  expect(await startup.entries()).toHaveLength(1)
  expect(await window.evaluate(() => self.workbench.helper("enable"))).toMatchObject({ ok: true })
  expect(await startup.helpers()).toHaveLength(1)
})

test("#34 a start the system refuses changes nothing, and Retry works once it is allowed", async ({ computer, start, startup }) => {
  const { window } = await start()
  await openRoutines(window)
  const allow = await startup.block()
  if (await startup.writesPastBlock()) {
    await allow()
    test.skip(true, "This account writes past a folder's access list, so the system can't refuse the start")
  }
  try {
    await helper(window).getByRole("button", { name: "Enable" }).click()
    await consent(window)
    await expect(helper(window).getByRole("alert")).toContainText("Couldn’t start background routines.")
    await expect(helper(window)).toContainText(/Disabled.*Unavailable/)
    await window.screenshot({ path: shot("failed") })
    expect(await startup.entries()).toEqual([])
    expect(await startup.helpers()).toEqual([])
    expect(await computer.settings()).toMatchObject({ enabled: false })
    expect(existsSync(join(computer.data, "helper"))).toBe(false)
  } finally {
    await allow()
  }
  const retry = helper(window).getByRole("button", { name: "Retry" })
  await expect(retry).toBeFocused()
  await retry.click()
  await expect(helper(window)).toContainText(/Enabled.*Available/, { timeout: 30_000 })
  await expect(helper(window).getByRole("alert")).toBeHidden()
  await expect(helper(window).getByRole("button", { name: "Stop" })).toBeFocused()
})

test("#34 cancelling the start in Settings takes it back", async ({ computer, start, startup }) => {
  const { window } = await start()
  const routines = row(window, "background-routines")
  const expectTakenBack = async () => {
    await expect(routines).toContainText(/Cancelled.*Enable/, { timeout: 30_000 })
    expect(await startup.entries()).toEqual([])
    expect(await startup.helpers()).toEqual([])
    expect(await computer.settings()).toMatchObject({ enabled: false })
  }
  await routines.getByRole("button", { name: "Enable" }).click()
  // Pressed in the page as soon as it is there, because a start can be over before a test looks again.
  const pressed = routines.evaluate(element => new Promise<string | null>(resolve => {
    const observer = new MutationObserver(() => {
      const [cancel, enable] = element.querySelectorAll<HTMLButtonElement>(":scope button")
      if (!element.textContent.includes("Starting…") || cancel?.textContent !== "Cancel") return
      observer.disconnect()
      cancel.click()
      // The pressed button keeps its place while Cancel stands beside it.
      resolve(enable?.getAttribute("aria-disabled") ?? null)
    })
    observer.observe(element, { childList: true, subtree: true, characterData: true })
  }))
  await consent(window)
  expect(await pressed).toBe("true")
  await expectTakenBack()

  // Cancel can also reach Workbench just after the start ended. The member said no all the same.
  const operation = window.evaluate(() => new Promise<string>(resolve => {
    const stop = self.workbench.subscribe(event => {
      if (event.type !== "row" || event.action !== "enable" || event.row.status !== "ready") return
      stop()
      void self.workbench.setup({ profile: event.profile, tool: event.row.tool, action: "cancel", operationId: event.operationId })
      resolve(event.operationId)
    })
  }))
  await routines.getByRole("button", { name: "Enable" }).click()
  await consent(window)
  await operation
  await expectTakenBack()
})

test("#35 one helper stays after the window closes, and the startup command brings it back", async ({ computer, start, startup }) => {
  const first = await start()
  await turnOn(first.window)
  const before = await startup.helpers()
  expect(before).toHaveLength(1)
  await leave(first.app)
  expect(await startup.helpers()).toEqual(before)
  // Nothing of the window that started it is left in it, such as its files and connections.
  if (process.platform === "linux") expect((await readdir(`/proc/${before[0]}/fd`)).length).toBeLessThan(40)
  // It keeps checking in with nobody there, every half minute.
  const seen = () => stat(join(computer.data, "helper", "check-in")).then(({ mtimeMs }) => mtimeMs)
  const left = await seen()
  await expect.poll(seen, { timeout: 90_000 }).toBeGreaterThan(left)

  const second = await start()
  await openRoutines(second.window)
  await expect(helper(second.window)).toContainText(/Enabled.*Available/)
  await expect(helper(second.window)).toContainText(CHECK_IN)
  expect(await startup.helpers()).toEqual(before)
  await leave(second.app)

  // Signing out ends the helper, and signing in runs the registered command.
  await startup.signOut()
  expect(await startup.helpers()).toEqual([])
  const signedOut = await seen()
  await startup.signIn()
  // Only a helper that holds the lock checks in, so from then on no other one can take its place.
  await expect.poll(seen).toBeGreaterThan(signedOut)
  await expect.poll(() => startup.helpers()).toHaveLength(1)
  const after = await startup.helpers()
  expect(after).not.toEqual(before)

  // Running it once more ends at once and leaves the one that is there.
  expect(await startup.runAgain()).toEqual([0])
  expect(await startup.helpers()).toEqual(after)

  const third = await start()
  await openRoutines(third.window)
  await expect(helper(third.window)).toContainText(/Enabled.*Available/)
  expect(await startup.helpers()).toEqual(after)
  await third.window.screenshot({ path: shot("after-sign-in") })
})

test("#35 a helper that is gone is shown as unavailable and starts again on Retry", async ({ start, startup }) => {
  const { window } = await start()
  await turnOn(window)
  await startup.signOut()
  await openRoutines(window)
  await window.getByRole("button", { name: "Workspace", exact: true }).click()
  await openRoutines(window)
  await expect(helper(window)).toContainText(/Enabled.*Unavailable/)
  await expect(helper(window).getByRole("alert")).toContainText("Couldn’t start background routines. The helper isn’t running.")
  await window.screenshot({ path: shot("unavailable") })
  await helper(window).getByRole("button", { name: "Retry" }).click()
  await expect(helper(window)).toContainText(/Enabled.*Available/, { timeout: 30_000 })
  expect(await startup.helpers()).toHaveLength(1)
})

test("#36 Stop ends the helper and its startup, and keeps the last check-in", async ({ computer, start, startup }) => {
  const first = await start()
  await turnOn(first.window)
  await helper(first.window).getByRole("button", { name: "Stop" }).click()
  await expect(helper(first.window)).toContainText(/Disabled.*Unavailable/, { timeout: 30_000 })
  await expect(helper(first.window)).toContainText(CHECK_IN)
  await expect(helper(first.window).getByRole("button", { name: "Enable" })).toBeVisible()
  await first.window.screenshot({ path: shot("stopped") })
  expect(await startup.entries()).toEqual([])
  expect(await startup.helpers()).toEqual([])
  expect(existsSync(join(computer.data, "helper"))).toBe(false)
  expect(await computer.settings()).toMatchObject({ enabled: false, lastSeenUtc: expect.any(String) })
  await leave(first.app)

  const second = await start()
  await openRoutines(second.window)
  await expect(helper(second.window)).toContainText(/Disabled.*Unavailable/)
  await expect(helper(second.window)).toContainText(CHECK_IN)
  await second.window.getByRole("button", { name: "Settings" }).click()
  await expect(row(second.window, "background-routines")).toContainText(/Installed.*Enable/)
})

test("#36 a damaged helper folder doesn't keep the member from turning the helper off and on again", async ({ computer, start, startup }) => {
  const first = await start()
  await turnOn(first.window)
  await startup.signOut()
  await writeFile(join(computer.data, "helper", "enrolment.json"), "")
  await helper(first.window).getByRole("button", { name: "Stop" }).click()
  await expect(helper(first.window)).toContainText(/Disabled.*Unavailable/, { timeout: 30_000 })
  expect(await startup.entries()).toEqual([])
  expect(existsSync(join(computer.data, "helper"))).toBe(false)

  await turnOn(first.window)
  await startup.signOut()
  await writeFile(join(computer.data, "helper", "enrolment.json"), "{ damaged")
  await first.window.getByRole("button", { name: "Workspace", exact: true }).click()
  await openRoutines(first.window)
  await expect(helper(first.window)).toContainText(/Enabled.*Unavailable/)
  await helper(first.window).getByRole("button", { name: "Retry" }).click()
  await expect(helper(first.window)).toContainText(/Enabled.*Available/, { timeout: 30_000 })
  expect(await startup.helpers()).toHaveLength(1)

  // A new window does the same by itself.
  await startup.signOut()
  await writeFile(join(computer.data, "helper", "enrolment.json"), "{ damaged")
  await leave(first.app)
  const { window } = await start()
  await openRoutines(window)
  await expect(helper(window)).toContainText(/Enabled.*Available/, { timeout: 30_000 })
  expect(await startup.helpers()).toHaveLength(1)
})

test("#36 an entry switched off in the system's own settings shows as disabled and can be stopped", async ({ start, startup }) => {
  const { window } = await start()
  await turnOn(window)
  await startup.switchOff()
  await window.getByRole("button", { name: "Workspace", exact: true }).click()
  await openRoutines(window)
  await expect(helper(window)).toContainText(/Disabled.*Available/)
  await helper(window).getByRole("button", { name: "Stop" }).click()
  await expect(helper(window)).toContainText(/Disabled.*Unavailable/, { timeout: 30_000 })
  expect(await startup.entries()).toEqual([])
  expect(await startup.helpers()).toEqual([])
})

test("Escape closes the question first and leaves full screen only when pressed again", async ({ start }) => {
  const { window } = await start()
  await openRoutines(window)
  await window.getByRole("button", { name: "Full screen", exact: true }).click()
  const leaveFull = window.getByRole("button", { name: "Exit full screen" })
  await expect(leaveFull).toBeVisible()
  await helper(window).getByRole("button", { name: "Enable" }).click()
  const question = window.getByRole("region", { name: /Start at login/ })
  await expect(question).toBeFocused()
  await window.keyboard.press("Escape")
  await expect(question).toBeHidden()
  await window.waitForTimeout(500)
  await expect(leaveFull).toBeVisible()
  await window.keyboard.press("Escape")
  await expect(window.getByRole("button", { name: "Full screen", exact: true })).toBeVisible()
})

test("Routines works from the keyboard at every width, and shows what a product reports", async ({ start }) => {
  const { app, window } = await start()
  await openRoutines(window)
  await helper(window).getByRole("button", { name: "Enable" }).focus()
  await window.keyboard.press("Enter")
  const question = window.getByRole("region", { name: /Start at login/ })
  await expect(question).toBeFocused()
  await window.screenshot({ path: shot("consent") })
  await window.keyboard.press("Escape")
  await expect(question).toBeHidden()
  await expect(helper(window).getByRole("button", { name: "Enable" })).toBeFocused()

  // Without a sign-in no product tells any, so the test sends the host's messages itself.
  const device: DeviceEvent = {
    type: "device", action: "status", working: false,
    device: { id: crypto.randomUUID(), name: hostname(), protocol: 1, version: "0.1.0", enabled: true, available: true, lastSeenUtc: new Date().toISOString() },
  }
  const row = { schedule: "0 2 * * *", timeZone: "UTC", nextUtc: "2030-01-02T02:00:00.000Z", adminOnly: false, canManage: true }
  const routines: RoutinesEvent = {
    type: "routines", unsaved: false,
    sources: [{ id: "mentat", product: "mentat", label: "Mentat", routinesPer: "project", reading: false }, { id: "fuseki", product: "fuseki", label: "Fuseki", routinesPer: "project", reading: false }],
    rows: [
      { ...row, id: "mentat/1", source: "mentat", label: "Mentat · Shop · Nightly distiller", name: "Nightly distiller", isOn: true, isTicked: true, state: { kind: "on" } },
      { ...row, id: "fuseki/1", source: "fuseki", label: "Fuseki · Launch · Weekly linker", name: "Weekly linker", isOn: false, isTicked: false, state: { kind: "off" } },
    ],
  }
  const send = (event: DeviceEvent | RoutinesEvent) => app.evaluate(({ BrowserWindow }, message) => BrowserWindow.getAllWindows()[0]?.webContents.send("workbench:event", message), event)
  await send(device)
  await expect(helper(window)).toContainText("Enabled")
  // The page asks the products once the helper is on. Their answer would take the place of this message.
  await window.evaluate(() => self.workbench.routines({ action: "refresh" }))
  await send(routines)
  await expect(helper(window)).toContainText("Stop keeps 1 routine on this computer from starting. It starts again once you enable this.")
  const list = window.getByRole("region", { name: "Routines", exact: true })
  await openProduct(window, "Fuseki")
  await expect(list.getByRole("listitem")).toContainText(/Weekly linker\s*Off/)
  await openProduct(window, "Mentat")
  await expect(list.getByRole("listitem")).toContainText(/Nightly distiller\s*On.*Next .*2030/)
  for (const [width, height] of [[1440, 900], [1280, 720], [390, 844]] as const) {
    await resize(app, window, width, height)
    await expectToFit(window)
    await window.screenshot({ path: shot(`fixture-${width}`) })
  }
})
