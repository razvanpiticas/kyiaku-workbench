import { existsSync } from "node:fs"
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import { hostname } from "node:os"
import { join } from "node:path"

import { CLAUDE_MANIFEST, CLAUDE_VERSION, claudeBinary, CODEX_MIRROR, CODEX_VERSION, codexInstaller, recordedPublishers, replace } from "../fixtures/publishers.ts"
import { holdMessages } from "./host-messages.ts"
import { signInFromLanding } from "./agent-session.ts"
import { expect, expectToFit, leave, pointAt, pressTwice, recordBrowser, resize, row, screen, servePublishers, siteOf, test } from "./workbench.ts"

const shot = (name: string) => `artifacts/screens/${name}.png`

test("#1 the first start shows this computer, the agent picker and one next step per tool", async ({ computer, start }) => {
  const { app, window } = await start()
  await expect(window.getByRole("heading", { name: "Set up your workspace" })).toBeVisible()
  await expect(window.locator(".computer")).toContainText(hostname())
  await expect(window.getByRole("radio", { name: "Claude Code" })).toBeChecked()
  await expect(row(window, "claude-code")).toContainText("Missing")
  await expect(row(window, "claude-code").getByRole("button", { name: "Install" })).toBeVisible()
  await expect(row(window, "codex").getByRole("button", { name: "Install" })).toBeVisible()
  await expect(row(window, "last30days")).toContainText(/Missing.*Install/)
  await expect(row(window, "treg")).toContainText(/Disconnected.*Connect/)
  await expect(row(window, "background-routines")).toContainText(/Installed.*Enable/)
  await expect(row(window, "claude-code")).toContainText(/Needs .+ · 4 GB of memory/)
  await expect(row(window, "codex")).toContainText(/Needs \S+/)
  await expect(row(window, "last30days")).toContainText("Needs Python 3.12 or later")
  await expect(row(window, "treg")).toContainText("Needs a Treg account")
  // Nothing was registered to start at login and no setup choice was made for the member.
  expect(await app.evaluate(({ app }) => app.getLoginItemSettings().openAtLogin)).toBe(false)
  expect(await computer.settings()).toMatchObject({ setup: "new", enabled: false })
  await window.screenshot({ path: shot("setup-first") })
})

test("#2 Settings shows what changed outside Workbench", async ({ computer, start }) => {
  await writeFile(join(computer.data, "settings.json"), JSON.stringify({
    schema: 1, deviceId: crypto.randomUUID(), setup: "deferred", textSize: "standard", enabled: false,
    selected: { agent: "claude-code", profileId: "default" },
  }))
  await computer.install("claude", { version: CLAUDE_VERSION })
  const { window } = await start()
  await window.getByRole("button", { name: "Settings" }).click()
  await expect(window.getByRole("heading", { name: "Agents and tools" })).toBeVisible()
  await expect(row(window, "claude-code")).toContainText(/2\.1\.352.*Installed.*Sign in/)
  await expect(row(window, "codex")).toContainText(/Missing.*Install/)
  await expect(row(window, "last30days")).toContainText(/Missing.*Install/)
  await expect(row(window, "treg")).toContainText(/Disconnected.*Connect/)
  await expect(row(window, "background-routines")).toContainText(/Installed.*Enable/)
  await window.screenshot({ path: shot("settings-agents") })

  // The member changes the computer from a terminal and comes back to the page.
  await computer.install("codex", { version: CODEX_VERSION })
  await window.getByRole("button", { name: "Workspace", exact: true }).click()
  await window.getByRole("button", { name: "Settings" }).click()
  await expect(row(window, "codex")).toContainText(/0\.179\.0.*Installed.*Sign in/)
})

for (const { tool, name, publisher, source } of [
  { tool: "claude-code", name: "Claude Code", publisher: "Anthropic, PBC", source: "https://downloads.claude.ai/" },
  { tool: "codex", name: "Codex", publisher: "OpenAI OpCo, LLC", source: "https://releases.openai.com/" },
]) {
  test(`#3 Install shows the plan for ${name} before anything changes`, async ({ computer, start }) => {
    const { app, window } = await start()
    await servePublishers(app, await recordedPublishers())
    await row(window, tool).getByRole("button", { name: "Install" }).click()
    const review = window.getByRole("region", { name: `Install ${name}` })
    await expect(review).toBeFocused()
    for (const text of [publisher, source, process.arch, "Operating system", "Prerequisites", "Changes to this computer", "MB download"]) {
      await expect(review).toContainText(text)
    }
    await window.screenshot({ path: shot(`review-${tool}`) })
    await review.getByRole("button", { name: "Cancel" }).click()
    await expect(review).toBeHidden()
    await expect(row(window, tool).getByRole("button", { name: "Install" })).toBeFocused()
    expect(computer.installedByPublishers()).toEqual([])
  })
}

test("#3 choosing the other agent keeps the open review", async ({ start }) => {
  const { app, window } = await start()
  await servePublishers(app, await recordedPublishers())
  await row(window, "codex").getByRole("button", { name: "Install" }).click()
  const review = window.getByRole("region", { name: "Install Codex" })
  await expect(review).toBeVisible()
  await window.getByRole("radio", { name: "Codex" }).click()
  // The tools kept in the other agent's profile are read, and the review is still there afterwards.
  await expect(window.getByRole("heading", { name: "Optional tools for Codex" })).toBeVisible()
  await expect(row(window, "treg")).toContainText(/Disconnected.*Connect/)
  await expect(row(window, "background-routines")).toContainText(/Installed.*Enable/)
  await expect(review).toBeVisible()
  await review.getByRole("button", { name: "Cancel" }).click()
  await expect(review).toBeHidden()
})

for (const { tool, name, download, progress, other } of [
  // OpenAI's script fetches the program itself, so only Claude Code's download has a size to measure.
  { tool: "claude-code", name: "Claude Code", download: claudeBinary(), progress: /Installing… [1-9]\d*%/, other: { command: "codex", tool: "codex", version: CODEX_VERSION } },
  { tool: "codex", name: "Codex", download: codexInstaller(), progress: /Installing…/, other: { command: "claude", tool: "claude-code", version: CLAUDE_VERSION } },
] as const) {
  test(`#5 and #6 one ${name} download runs, survives leaving the page and stops on Cancel`, async ({ computer, start }) => {
    await computer.install(other.command, { version: other.version })
    const { app, window } = await start()
    await servePublishers(app, { ...await recordedPublishers(), [download]: Buffer.alloc(512 * 1024) }, download)
    const agent = row(window, tool)
    await agent.getByRole("button", { name: "Install" }).click()
    await window.getByRole("region", { name: `Install ${name}` }).getByRole("button", { name: "Install" }).click()
    await expect(agent).toContainText(progress)
    await expect(window.getByRole("progressbar")).toHaveCount(1)
    await expect.poll(() => readdir(join(computer.data, "downloads")).catch(() => [])).toHaveLength(1)

    // A second request for the same step joins the first one.
    await window.evaluate(chosen => void self.workbench.setup({
      profile: { agent: chosen, profileId: "default" }, tool: chosen, action: "install",
      operationId: crypto.randomUUID(), planId: crypto.randomUUID(),
    }), tool)
    await window.getByRole("button", { name: "Set up later" }).click()
    await window.getByRole("button", { name: "Settings" }).click()
    await expect(agent).toContainText("Installing…")
    await expect(window.getByRole("progressbar")).toHaveCount(1)
    expect(await readdir(join(computer.data, "downloads"))).toHaveLength(1)
    await window.screenshot({ path: shot(`installing-${tool}`) })

    await agent.getByRole("button", { name: "Cancel" }).click()
    await expect(agent).toContainText("Cancelled")
    await expect(agent.getByRole("button", { name: "Install" })).toBeVisible()
    await expect(row(window, other.tool)).toContainText(/Installed.*Sign in/)
    expect(await readdir(join(computer.data, "downloads"))).toEqual([])
    expect(computer.installedByPublishers()).toEqual([])
    await window.screenshot({ path: shot(`cancelled-${tool}`) })
  })
}

test("#4 the second press of a double click on Install reaches nothing that moved under the mouse", async ({ computer, start }) => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true })
  const { app, window } = await start()
  await servePublishers(app, { ...await recordedPublishers(), [codexInstaller()]: Buffer.alloc(64 * 1024) }, codexInstaller())
  const proceed = window.getByRole("button", { name: "Continue" })
  await expect(proceed).toBeEnabled()
  await row(window, "codex").getByRole("button", { name: "Install" }).click()
  const review = window.getByRole("region", { name: "Install Codex" })
  const install = review.getByRole("button", { name: "Install" })
  await install.scrollIntoViewIfNeeded()
  // At some sizes the page shifts Continue there by itself once the review is gone. Here it does at every size.
  const place = await install.boundingBox()
  if (!place) throw new Error("The button isn't on the screen")
  await window.addStyleTag({ content: `.setup:not(:has(.review)) footer .primary{position:fixed;left:${place.x}px;top:${place.y}px;width:${place.width}px;height:${place.height}px;z-index:9}` })
  await pressTwice(window, install)
  await expect(review).toBeHidden()
  await expect(row(window, "codex")).toContainText("Installing…")
  // Longer than a start of the agent needs to show itself.
  await window.waitForTimeout(1500)
  await expect(window.getByRole("heading", { name: "Set up your workspace" })).toBeVisible()
  await expect(proceed).toBeEnabled()
  expect((await computer.settings() as { setup: string }).setup).toBe("new")
  await row(window, "codex").getByRole("button", { name: "Cancel" }).click()
  await expect(row(window, "codex")).toContainText("Cancelled")
  // A press of its own works in the same place.
  await proceed.click()
  await expect(screen(window, "Claude Code terminal")).toContainText("> ")
})

test("quick presses on different controls all count, and only a double click is held back", async ({ start }) => {
  const { window } = await start()
  await window.getByRole("button", { name: "Set up later" }).click()
  await window.evaluate(() => {
    // Two buttons that take turns in one place, beside the controls of the window itself.
    const place = "position:fixed;left:300px;bottom:100px;width:80px;height:40px;z-index:99"
    document.body.insertAdjacentHTML("beforeend", `<button id="one" style="${place}">One</button><button id="two" style="${place};display:none">Two</button>`)
    const [one, two] = ["one", "two"].map(id => document.getElementById(id))
    one?.addEventListener("click", () => {
      one.style.display = "none"
      if (two) two.style.display = ""
    })
    Object.assign(globalThis, { pressed: [] })
    document.addEventListener("click", ({ target }) => {
      (globalThis as unknown as { pressed: string[] }).pressed.push((target as Element).closest("button")?.textContent ?? "nothing")
    })
  })
  const pressed = () => window.evaluate(() => (globalThis as unknown as { pressed: string[] }).pressed.splice(0))
  const centre = async (name: string) => {
    const box = await window.getByRole("button", { name, exact: true }).boundingBox()
    if (!box) throw new Error(`${name} isn't on the screen`)
    return [box.x + box.width / 2, box.y + box.height / 2] as const
  }
  const spots = [await centre("Routines"), await centre("Settings"), await centre("Workspace"), await centre("Routines")]
  for (const spot of spots) await window.mouse.click(...spot)
  expect(await pressed()).toEqual(["Routines", "Settings", "Workspace", "Routines"])

  // A press that just missed a button did nothing, so the next one isn't its second half.
  const [x, y] = await centre("One")
  await window.mouse.click(x, y - 22)
  await window.mouse.click(x, y - 18)
  expect(await pressed()).toEqual(["nothing", "One"])
  // The second half of that double click, and then one that somebody meant, with no more than a third of a second between.
  await window.mouse.click(x, y - 18)
  expect(await pressed()).toEqual([])
  for (let press = 0; press < 2; press += 1) {
    await window.waitForTimeout(300)
    await window.mouse.click(x, y - 18)
  }
  expect(await pressed()).toEqual(["Two"])
})

test("#6 and #8 Claude Code signs in with its own command, and leaving or cancelling keeps setup whole", async ({ computer, start }) => {
  await computer.install("claude", { version: CLAUDE_VERSION })
  const { app, window } = await start()
  const opened = await recordBrowser(app)
  const claude = row(window, "claude-code")
  const proceed = window.getByRole("button", { name: "Continue" })
  await claude.getByRole("button", { name: "Sign in" }).click()
  const choice = window.getByRole("region", { name: "Sign in to Claude Code" })
  await expect(choice).toBeFocused()
  await window.screenshot({ path: shot("sign-in-methods") })
  await window.keyboard.press("Escape")
  await expect(choice).toBeHidden()
  await expect(claude.getByRole("button", { name: "Sign in" })).toBeFocused()
  expect((await computer.calls("claude")).filter(call => call.includes("login"))).toEqual([])

  await claude.getByRole("button", { name: "Sign in" }).click()
  await choice.getByRole("button", { name: "Claude subscription" }).click()
  const terminal = screen(window, "Sign in to Claude Code")
  await expect(terminal).toContainText("Paste code here if prompted")
  await expect(proceed).toBeDisabled()
  // The browser may stay closed, so the printed address opens too.
  const { x, y } = await pointAt(window, terminal.getByText("https://claude.ai/oauth/authorize?fixture=1"))
  await window.mouse.click(x, y)
  await expect.poll(opened).toEqual(["https://claude.ai/oauth/authorize?fixture=1"])
  await window.screenshot({ path: shot("signing-in-claude-code") })

  // The same terminal is still there after a look at the workspace.
  await window.getByRole("button", { name: "Set up later" }).click()
  await window.getByRole("button", { name: "Settings" }).click()
  await expect(terminal).toContainText("Paste code here if prompted")
  await claude.getByRole("button", { name: "Cancel" }).click()
  await expect(claude).toContainText(/2\.1\.352.*Cancelled.*Sign in/)
  await expect(terminal).toBeHidden()

  // A wrong code is the agent's refusal, and the member may try again.
  await claude.getByRole("button", { name: "Sign in" }).click()
  await choice.getByRole("button", { name: "Anthropic Console" }).click()
  await expect(terminal).toContainText("Paste code here if prompted")
  await window.keyboard.type("bad-code\r")
  await expect(claude).toContainText("The sign-in to Claude Code wasn't completed.")
  await claude.getByRole("button", { name: "Retry" }).click()
  await choice.getByRole("button", { name: "Single sign-on" }).click()
  await expect(terminal).toContainText("Paste code here if prompted")
  await window.keyboard.type("good-code\r")
  await expect(claude).toContainText(/2\.1\.352 · member@example\.test.*Ready.*Test/)
  await expect(proceed).toBeEnabled()
  expect((await computer.calls("claude")).filter(call => call.includes("login")))
    .toEqual(["claude auth login --claudeai", "claude auth login --console", "claude auth login --sso"])
})

test("#8 Codex ends ready through its own page, and a product sign-in changes neither agent", async ({ computer, products, start }) => {
  await computer.install("claude", { version: CLAUDE_VERSION })
  await computer.install("codex", { version: CODEX_VERSION })
  const { app, window } = await start()
  const opened = await recordBrowser(app)
  await products.serve(app, "mentat")
  await window.getByRole("button", { name: "Set up later" }).click()
  await window.getByRole("button", { name: "Mentat", exact: true }).click()
  const heading = () => siteOf(app, products.mentat)?.getByRole("heading").textContent()
  await signInFromLanding(app, products.mentat)
  await expect.poll(heading).toBe("Product page")
  await window.getByRole("button", { name: "Settings" }).click()
  const codex = row(window, "codex")
  for (const tool of ["claude-code", "codex"]) await expect(row(window, tool)).toContainText(/Installed.*Sign in/)
  await expect(window.getByRole("button", { name: "Continue" })).toBeDisabled()

  await codex.getByRole("button", { name: "Sign in" }).click()
  await expect.poll(opened).toEqual([expect.stringContaining("https://auth.openai.com/")])
  await computer.finishSignIn("codex")
  await expect(codex).toContainText(/0\.179\.0 · member@example\.test.*Ready.*Test/)
  // Claude Code is still the selected one, and it isn't ready.
  await expect(window.getByRole("button", { name: "Continue" })).toBeDisabled()
  await window.getByRole("radio", { name: "Codex" }).click()
  await expect(window.getByRole("button", { name: "Continue" })).toBeEnabled()
})

test("#9 choosing the other agent shows its own account and tools, and leaves both profiles alone", async ({ computer, start }) => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true, email: "claude@example.test", treg: "connected" })
  await computer.install("codex", { version: CODEX_VERSION, signedIn: true, email: "codex@example.test", plugins: ["last30days@last30days-skill"] })
  await writeFile(join(computer.home, ".claude", "settings.json"), "{}")
  await writeFile(join(computer.home, ".codex", "config.toml"), "model = \"mine\"\n")
  const { window } = await start()
  const shows = async (treg: RegExp, research: RegExp) => {
    await expect(row(window, "claude-code")).toContainText(/2\.1\.352 · claude@example\.test.*Ready/)
    await expect(row(window, "codex")).toContainText(/0\.179\.0 · codex@example\.test.*Ready/)
    await expect(row(window, "treg")).toContainText(treg)
    await expect(row(window, "last30days")).toContainText(research)
  }
  await shows(/Ready.*Test/, /Missing.*Install/)
  await window.getByRole("radio", { name: "Codex" }).click()
  await expect(window.getByRole("heading", { name: "Optional tools for Codex" })).toBeVisible()
  await shows(/Disconnected.*Connect/, /5\.0\.1.*Installed/)
  await window.screenshot({ path: shot("both-agents-ready") })
  await window.getByRole("radio", { name: "Claude Code" }).click()
  await shows(/Ready.*Test/, /Missing.*Install/)
  expect(await readdir(join(computer.home, ".claude"))).toEqual(["settings.json"])
  expect(await readFile(join(computer.home, ".codex", "config.toml"), "utf8")).toBe("model = \"mine\"\n")
})

test("#17 a step's button doesn't move while the other rows finish their first check", async ({ computer, start }) => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true })
  await computer.install("codex", { version: CODEX_VERSION, signedIn: true, holds: true })
  const { window } = await start()
  // Every place where a button of the page stood once it was there.
  await window.evaluate(() => {
    const places = new Map<string, Set<string>>()
    Object.assign(globalThis, { places })
    const look = () => {
      for (const button of document.querySelectorAll(".setup .row button")) {
        const name = `${button.closest("[data-tool]")?.getAttribute("data-tool")} ${button.textContent}`
        const { x, y } = button.getBoundingClientRect()
        places.set(name, (places.get(name) ?? new Set()).add(`${Math.round(x)},${Math.round(y)}`))
      }
      requestAnimationFrame(look)
    }
    look()
  })
  await expect.poll(() => computer.held("codex")).not.toEqual([])
  // The other rows' checks are over while Codex is still checking.
  await window.evaluate(() => new Promise<void>(resolve => {
    const over = new Set<string>()
    self.workbench.subscribe(event => {
      if (event.type === "row" && event.row.tool !== "codex" && event.row.status !== "checking") over.add(event.row.tool)
      if (over.size === 4) resolve()
    })
  }))
  await expect(row(window, "claude-code")).toContainText("Checking…")
  const install = row(window, "last30days").getByRole("button", { name: "Install" })
  await computer.release("codex")
  await expect(row(window, "codex")).toContainText(/Ready.*Test/)
  await expect(install).toBeVisible()
  await expect(window.locator("[data-status=checking]")).toHaveCount(0)
  const moved = await window.evaluate(() => [...(globalThis as unknown as { places: Map<string, Set<string>> }).places]
    .filter(([, places]) => places.size > 1).map(([name, places]) => `${name}: ${[...places].join(" ")}`))
  expect(moved).toEqual([])

  // A step pressed at once gets its review, which takes the keyboard.
  await install.click()
  const review = window.getByRole("region", { name: "Install last30days" })
  await expect(review).toBeFocused()
  await window.keyboard.press("Escape")
  await expect(review).toBeHidden()
  await expect(install).toBeFocused()
})

test("#17 a step that is pressed before the window heard of the check runs after it", async ({ computer, start }) => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true })
  const { app, window } = await start()
  const claude = row(window, "claude-code")
  await expect(claude).toContainText(/Ready.*Test/)
  await window.getByRole("button", { name: "Set up later" }).click()
  await expect(window.getByRole("button", { name: "Settings" })).toBeVisible()
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true, holds: true })
  const deliver = await holdMessages(app)
  await window.getByRole("button", { name: "Settings" }).click()
  await expect.poll(() => computer.held("claude")).not.toEqual([])
  const ended = window.evaluate(() => new Promise<string>(resolve => {
    self.workbench.subscribe(event => {
      if (event.type === "row" && event.row.tool === "claude-code" && event.action === "test" && event.row.status !== "working") resolve(event.row.status)
    })
  }))
  await claude.getByRole("button", { name: "Test" }).click()
  await deliver()
  await expect(claude).toContainText("Checking…")
  await computer.release("claude")
  expect(await ended).toBe("ready")
})

test("#5 pressing a step twice starts it once, and pressing Cancel twice doesn't start it again", async ({ computer, start }) => {
  await computer.install("codex", { version: CODEX_VERSION })
  const { app, window } = await start()
  const opened = await recordBrowser(app)
  const codex = row(window, "codex")
  await pressTwice(window, codex.getByRole("button", { name: "Sign in" }))
  await expect.poll(opened).toHaveLength(1)
  await expect(codex).toContainText("Signing in…")
  await window.screenshot({ path: shot("signing-in") })
  await pressTwice(window, codex.getByRole("button", { name: "Cancel" }))
  await expect(codex).toContainText(/Cancelled.*Sign in/)

  // The keyboard stays on the step, so a second Enter reaches nothing else.
  await codex.getByRole("button", { name: "Sign in" }).focus()
  await window.keyboard.press("Enter")
  await expect(codex).toContainText("Signing in…")
  await window.keyboard.press("Enter")
  await expect.poll(opened).toHaveLength(2)
  await expect(codex).toContainText("Signing in…")
  expect((await computer.calls("codex")).filter(call => call.endsWith("account/login/start"))).toHaveLength(2)
})

test("#6 cancelling a sign-in keeps the agent and offers Sign in again", async ({ computer, start }) => {
  await computer.install("codex", { version: CODEX_VERSION })
  const { app, window } = await start()
  const opened = await recordBrowser(app)
  const codex = row(window, "codex")
  await codex.getByRole("button", { name: "Sign in" }).click()
  await expect(codex).toContainText("Signing in…")
  await expect.poll(opened).toEqual([expect.stringContaining("https://auth.openai.com/")])
  await codex.getByRole("button", { name: "Cancel" }).click()
  await expect(codex).toContainText(/0\.179\.0.*Cancelled.*Sign in/)
  expect(await computer.calls("codex")).toContain("codex app-server account/login/cancel")
})

test("#6 a sign-in that Codex never answers can be cancelled, and leaving ends it", async ({ computer, start }) => {
  await computer.install("codex", { version: CODEX_VERSION, ignores: ["account/login/start"] })
  const { app, window } = await start()
  const codex = row(window, "codex")
  const waiting = async (count: number) => {
    await codex.getByRole("button", { name: "Sign in" }).click()
    await expect.poll(async () => (await computer.calls("codex")).filter(call => call.endsWith("account/login/start"))).toHaveLength(count)
  }
  await waiting(1)
  await codex.getByRole("button", { name: "Cancel" }).click()
  await expect(codex).toContainText(/0\.179\.0.*Cancelled.*Sign in/)

  await waiting(2)
  await leave(app)
})

test("#7 a changed release list is refused and Retry works once it is right again", async ({ computer, start }) => {
  const { app, window } = await start()
  const routes = await recordedPublishers()
  const manifest = routes[CLAUDE_MANIFEST] ?? Buffer.of()
  await servePublishers(app, { ...routes, [CLAUDE_MANIFEST]: replace(manifest, "\"size\": ", "\"size\": 1") })
  const claude = row(window, "claude-code")
  await claude.getByRole("button", { name: "Install" }).click()
  await expect(claude).toContainText("Verification failed. The release list isn't signed by Anthropic.")
  await window.screenshot({ path: shot("verification-failed") })

  await servePublishers(app, routes)
  await claude.getByRole("button", { name: "Retry" }).click()
  await window.getByRole("region", { name: "Install Claude Code" }).getByRole("button", { name: "Install" }).click()
  // The address of the program itself isn't served, so the download fails like a lost connection.
  await expect(claude).toContainText("Connection failed.")
  await expect(claude.getByRole("button", { name: "Retry" })).toBeVisible()
  expect(computer.installedByPublishers()).toEqual([])
  await window.getByRole("button", { name: "Set up later" }).click()
  await expect(window.getByRole("button", { name: "Mentat", exact: true })).toBeVisible()
})

for (const { tool, name, download } of [
  { tool: "claude-code", name: "Claude Code", download: claudeBinary() },
  { tool: "codex", name: "Codex", download: codexInstaller() },
]) {
  test(`#7 a changed ${name} program never runs`, async ({ computer, start }) => {
    const { app, window } = await start()
    await servePublishers(app, { ...await recordedPublishers(), [download]: Buffer.from("changed") })
    const agent = row(window, tool)
    await agent.getByRole("button", { name: "Install" }).click()
    await window.getByRole("region", { name: `Install ${name}` }).getByRole("button", { name: "Install" }).click()
    await expect(agent).toContainText("Verification failed. The download doesn't match the publisher's checksum.")
    expect(await readdir(join(computer.data, "downloads"))).toEqual([])
    expect(computer.installedByPublishers()).toEqual([])
  })
}

test("#7 Codex checksums that OpenAI and GitHub don't share are refused until they match", async ({ start }) => {
  const { app, window } = await start()
  const routes = await recordedPublishers()
  await servePublishers(app, { ...routes, [CODEX_MIRROR]: replace(routes[CODEX_MIRROR] ?? Buffer.of(), "sha256:", "sha256:0") })
  const codex = row(window, "codex")
  await codex.getByRole("button", { name: "Install" }).click()
  await expect(codex).toContainText("Verification failed. OpenAI's release host and GitHub list different checksums.")
  await servePublishers(app, routes)
  await codex.getByRole("button", { name: "Retry" }).click()
  await expect(window.getByRole("region", { name: "Install Codex" })).toBeVisible()
})

test("#7 an unsupported platform leads to the publisher's instructions", async ({ start }) => {
  const { app, window } = await start()
  const opened = await recordBrowser(app)
  const routes = await recordedPublishers()
  for (const url of Object.keys(routes).filter(url => url.includes("codex"))) {
    routes[url] = replace(routes[url] ?? Buffer.of(), "codex-package-", "codex-other-")
  }
  await servePublishers(app, routes)
  await row(window, "codex").getByRole("button", { name: "Install" }).click()
  await expect(row(window, "codex")).toContainText("Unsupported platform.")
  await row(window, "codex").getByRole("button", { name: "Publisher setup instructions" }).click()
  await expect.poll(opened).toEqual(["https://learn.chatgpt.com/docs/codex/cli"])
})

test("#7 a command that never answers times out with Retry", async ({ computer, start }) => {
  await computer.install("codex", { version: CODEX_VERSION, holds: true })
  const { window } = await start()
  await expect(row(window, "codex")).toContainText("Check timed out")
  await computer.install("codex", { version: CODEX_VERSION })
  await row(window, "codex").getByRole("button", { name: "Retry" }).click()
  await expect(row(window, "codex")).toContainText(/Installed.*Sign in/)
})

test("#7 agents that don't answer everything still show what is known", async ({ computer, start }) => {
  await computer.install("claude", { version: CLAUDE_VERSION, background: true })
  await computer.install("codex", { version: CODEX_VERSION, signedIn: true, ignores: ["initialize"] })
  const { app, window } = await start()
  await expect(row(window, "claude-code")).toContainText(/2\.1\.352.*Installed.*Sign in/)
  await expect(row(window, "codex")).toContainText(/0\.179\.0.*Ready.*Test/)

  // The background program still runs and holds its output, and Workbench leaves without it.
  await leave(app)
  await computer.stopBackground("claude")
})

test("#7 a shell that can't be read is named beside the agents, and Retry is offered", async ({ start }) => {
  test.skip(process.platform === "win32", "Windows gives every program the same variables")
  const { window } = await start({ SHELL: "/bin/false" })
  for (const tool of ["claude-code", "codex", "last30days", "treg"]) {
    await expect(row(window, tool)).toContainText("Workbench couldn't read the settings of your shell (/bin/false).")
    await expect(row(window, tool).getByRole("button", { name: "Retry" })).toBeVisible()
  }
})

test("#7 a download left by a crash is gone after the next start", async ({ computer, start }) => {
  const downloads = join(computer.data, "downloads")
  await mkdir(join(downloads, "install-crash"), { recursive: true })
  await writeFile(join(downloads, "install-crash", "claude"), "half a program")
  await start()
  await expect.poll(() => existsSync(downloads)).toBe(false)
})

test("setup works from the keyboard at every width", async ({ start }) => {
  const { app, window } = await start()
  await servePublishers(app, await recordedPublishers())
  await row(window, "codex").getByRole("button", { name: "Install" }).focus()
  await window.keyboard.press("Enter")
  const review = window.getByRole("region", { name: "Install Codex" })
  await expect(review).toBeFocused()
  await window.keyboard.press("Escape")
  await expect(review).toBeHidden()
  await mkdir("artifacts/screens", { recursive: true })
  for (const [width, height] of [[1440, 900], [1280, 720], [390, 844]] as const) {
    await resize(app, window, width, height)
    await expectToFit(window)
    await window.screenshot({ path: shot(`setup-${width}`) })
  }
})

test("#11 a choice that can't be saved says so, and works once it can be", async ({ computer, start }) => {
  const { window } = await start()
  await expect(window.getByRole("heading", { name: "Set up your workspace" })).toBeVisible()
  const unlockSettings = await computer.lockSettings()

  const alert = window.getByRole("alert")
  await window.getByRole("button", { name: "Set up later" }).click()
  await expect(alert).toContainText("Your choice couldn't be saved.")
  await expect(window.getByRole("heading", { name: "Set up your workspace" })).toBeVisible()
  await window.screenshot({ path: shot("setup-not-saved") })
  await window.getByRole("radio", { name: "Codex" }).click()
  // The message moves to the choice that failed last.
  await expect(window.locator(".picker + [role=alert]")).toContainText("Your choice couldn't be saved.")
  await expect(alert).toHaveCount(1)
  await expect(window.getByRole("radio", { name: "Claude Code" })).toBeChecked()
  await window.screenshot({ path: shot("agent-not-saved") })
  expect((await readdir(computer.data)).filter(file => file.endsWith(".next"))).toEqual([])

  await unlockSettings()
  await window.getByRole("button", { name: "Set up later" }).click()
  await expect(window.getByRole("button", { name: "Mentat", exact: true })).toBeVisible()
  expect(await computer.settings()).toMatchObject({ setup: "deferred" })
})
