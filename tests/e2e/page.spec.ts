import { spawn } from "node:child_process"
import { readdir } from "node:fs/promises"
import { connect } from "node:net"
import { join } from "node:path"

import type { ElectronApplication, Page } from "@playwright/test"

import type { Computer, SessionServer } from "../fixtures/computer.ts"
import { AGENTS, connectAgent, dataOf, openSite, textOf, type TestAgent } from "./agent-session.ts"
import { expect, screen, siteOf, slotOf, test, views, type Products } from "./workbench.ts"

const GATEWAY = "https://gateway.benevox.dev/studio/videos/1"
/** Small copies of what the real sites have. Everything an agent must not see or cause is marked as such. */
const PAGE = `<style>body{margin:0;font:16px sans-serif}.far{margin-top:1600px}.lid{position:fixed;right:0;bottom:0;width:300px;height:80px;background:#222}</style>
  <h1>Videos</h1><p>12 videos</p>
  <label>Search <input id="search" value="old" oninput="out.textContent = 'matches ' + value + (event.isTrusted ? '' : ' untrusted')"></label>
  <button onclick="out.textContent = 'form opened'">New video</button>
  <button disabled>Not now</button>
  <button id="delete" onclick="fetch('${GATEWAY}', { method: 'DELETE' }).then(() => out.textContent = 'asked', () => out.textContent = 'not deleted')">Delete</button>
  <button id="save" onclick="fetch('${GATEWAY}/title', { method: 'PUT' }).finally(() => out.textContent = 'saved')">Save</button>
  <button id="ask" onclick="document.getElementById('account').hidden = false">Account</button>
  <a href="/dashboard/studio/videos/1">From first build to first customer</a>
  <a href="https://elsewhere.test/">Elsewhere</a>
  <table><tr><td>Title</td><td>Ready</td></tr></table>
  <form id="account" hidden><input type="password" value="hunter2"><input autocomplete="one-time-code" value="112233"></form>
  <p style="display:none">not drawn</p><p style="opacity:0">seen through</p><p hidden>put away</p>
  <p style="position:fixed;right:10px;bottom:10px">under the lid</p><div class="lid"></div>
  <p id="out">nothing yet</p><p class="far">far below</p>`

interface View { readonly product: string, readonly address: string, readonly title: string, readonly width: number, readonly height: number, readonly scrollTop: number }
interface Reading extends View { readonly text: string, readonly complete: boolean }

async function openVideos(
  computer: Computer, products: Products, start: Parameters<typeof connectAgent>[0]["start"], agent: TestAgent,
  { product = "benevox", page = PAGE }: { product?: "benevox" | "fuseki" | "mentat", page?: string } = {},
) {
  products[product].page = page
  const { app, window } = await connectAgent({ computer, products, start }, agent, [])
  await openSite(products, app, window, product)
  const ask = (tool: string, input?: object) => computer.ask(agent.command, tool, input)
  const read = async () => dataOf<Reading>(await ask("read_page"))
  /** The handle of a control, taken from a new look at the page. */
  const handleOf = async (control: string) => {
    const { text } = await read()
    const handle = new RegExp(`\\[(e\\d+-\\d+) ${control}`).exec(text)?.[1]
    if (!handle) throw new Error(`No ${control} in ${text}`)
    return { handle }
  }
  const site = siteOf(app, products[product])
  if (!site) throw new Error("The product has no view")
  return { app, window, ask, read, handleOf, site }
}

/**
 * Stops the clock of Workbench. What somebody does right after an agent may take a busy computer longer than that
 * lasts. The returned function moves the clock on.
 */
async function stopClock(app: ElectronApplication): Promise<(milliseconds: number) => Promise<void>> {
  const turn = (milliseconds: number) => app.evaluate((_electron, by) => {
    const at = Date.now() + by
    Date.now = () => at
  }, milliseconds)
  await turn(0)
  return turn
}

/** A click of the member, which doesn't come from Workbench. */
const memberClicks = (app: ElectronApplication, site: Page, id: string) => site.evaluate(name => {
  const { x, y, width, height } = document.getElementById(name)?.getBoundingClientRect() ?? new DOMRect()
  return { x: Math.round(x + width / 2), y: Math.round(y + height / 2) }
}, id).then(point => app.evaluate(({ webContents }, { origin, ...at }) => {
  const contents = webContents.getAllWebContents().find(candidate => candidate.getURL().startsWith(origin))
  for (const type of ["mouseDown", "mouseUp"] as const) contents?.sendInputEvent({ type, ...at, button: "left", clickCount: 1 })
}, { ...point, origin: new URL(site.url()).origin }))

for (const agent of AGENTS) {
  test(`#23 ${agent.name} reads, pictures, types, clicks, scrolls and opens pages of the site on screen`, async ({ computer, products, start }) => {
    const { app, window, ask, read, handleOf, site } = await openVideos(computer, products, start, agent)
    const first = await read()
    expect(first).toMatchObject({ product: "Benevox", address: "https://benevox.dev/dashboard", title: "Product", complete: true })
    expect(first.text.split("\n").slice(0, 2)).toEqual(["# Videos", "12 videos"])
    expect(first.text).toMatch(/\[e1-0 field "Search" value="old"\].*\[e1-1 button "New video"\].*\[e1-2 button "Not now" disabled\]/)
    expect(first.text).toContain("Title | Ready")
    // Only what the member can see.
    for (const unseen of ["not drawn", "seen through", "put away", "under the lid", "far below"]) expect(first.text).not.toContain(unseen)

    expect(dataOf<View>(await ask("type", { ...await handleOf("field \"Search\""), text: "launch" }))).toMatchObject({ product: "Benevox" })
    expect((await read()).text).toContain("matches launch")
    expect((await read()).text).not.toContain("untrusted")
    expect(await site.locator("#search").inputValue()).toBe("launch")
    await ask("type", { ...await handleOf("field \"Search\""), text: "" })
    expect(await site.locator("#search").inputValue()).toBe("")
    await ask("click", await handleOf("button \"New video\""))
    expect((await read()).text).toContain("form opened")
    expect(textOf(await ask("click", await handleOf("button \"Not now\"")))).toContain("switched off")
    expect(textOf(await ask("type", { ...await handleOf("button \"New video\""), text: "x" }))).toContain("Nothing can be typed")

    const view = dataOf<View>(await ask("current_view"))
    const picture = await ask("screenshot")
    expect(dataOf<View>(picture)).toEqual(view)
    const image = picture.content?.[1]
    expect(image).toMatchObject({ type: "image", mimeType: "image/png" })
    const png = Buffer.from(image?.data ?? "", "base64")
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([view.width, view.height])
    expect((await views(app)).find(({ visible }) => visible)?.bounds).toMatchObject({ width: view.width, height: view.height })

    expect(dataOf<View>(await ask("scroll", { deltaY: 5000 })).scrollTop).toBeGreaterThan(500)
    expect((await read()).text).toContain("far below")
    expect((await read()).text).not.toContain("12 videos")
    expect(dataOf<View>(await ask("scroll", { deltaY: -5000 })).scrollTop).toBe(0)

    // The member keeps typing to the agent while it uses the page.
    await window.getByRole("region", { name: `${agent.name} terminal` }).getByRole("textbox").focus()
    const link = await handleOf("link \"From first build to first customer\"")
    expect(dataOf<View>(await ask("click", link))).toMatchObject({ address: "https://benevox.dev/dashboard/studio/videos/1" })
    await window.keyboard.type("hello\r")
    await expect(screen(window, `${agent.name} terminal`)).toContainText("you said hello")
    // A handle of the page before opens nothing on this one.
    expect(textOf(await ask("click", link))).toBe("The page changed since it was read. Read it again.")
    expect(dataOf<View>(await ask("navigate", { webUrl: "https://benevox.dev/dashboard/studio?view=table#top" })))
      .toMatchObject({ product: "Benevox", address: "https://benevox.dev/dashboard/studio?view=table" })
    await window.screenshot({ path: `artifacts/screens/page-${agent.command}.png` })
  })
}

test("#23 a password or code on the page is never read, pictured or typed into", async ({ computer, products, start }) => {
  const { ask, read, handleOf } = await openVideos(computer, products, start, AGENTS[0])
  await ask("click", await handleOf("button \"Account\""))
  const { text } = await read()
  expect(text).toContain("[secret field] [secret field]")
  for (const secret of ["hunter2", "112233"]) expect(text).not.toContain(secret)
  const picture = await ask("screenshot")
  expect(picture).toMatchObject({ isError: true, content: [{ type: "text" }] })
  expect(textOf(picture)).toContain("No picture was taken")
})

test("#23 a picture is refused for what an embedded page or a component shows, or may show", async ({ computer, products, start }) => {
  const card = "<input autocomplete='cc-number' value='4242 4242 4242 4242'>"
  const { ask, handleOf } = await openVideos(computer, products, start, AGENTS[0], { page: `<h1>Plan</h1>
    <button onclick="out.innerHTML = &quot;<iframe srcdoc='<p>Nothing secret</p>'></iframe>&quot;">Plain</button>
    <button onclick="out.innerHTML = ''; out.append(Object.assign(document.createElement('iframe'), { srcdoc: card.innerHTML }))">Card</button>
    <button onclick="out.innerHTML = ''; out.append(Object.assign(document.createElement('iframe'), { srcdoc: card.innerHTML, style: 'display:none' }))">Put away</button>
    <button onclick="out.innerHTML = ''; out.append(document.createElement('div')); out.firstChild.attachShadow({ mode: 'open' }).innerHTML = card.innerHTML">Component</button>
    <button onclick="out.innerHTML = &quot;<iframe src='https://elsewhere.test/'></iframe>&quot;">Elsewhere</button>
    <button onclick="out.innerHTML = &quot;<iframe src='/api/auth/session'></iframe>&quot;">Answer</button>
    <template id="card">${card}</template><div id="out"></div>` })
  const pictureAfter = async (button: string) => {
    expect((await ask("click", await handleOf(`button "${button}"`))).isError).toBeFalsy()
    return ask("screenshot")
  }
  for (const harmless of ["Plain", "Put away"]) expect((await pictureAfter(harmless)).content?.[1]).toMatchObject({ type: "image" })
  for (const secret of ["Card", "Component"]) expect(textOf(await pictureAfter(secret))).toBe("A field for a password, code or card is on screen. No picture was taken.")
  for (const closed of ["Elsewhere", "Answer"]) {
    expect((await ask("click", await handleOf(`button "${closed}"`))).isError).toBeFalsy()
    // An embedded page starts empty, and a busy computer takes a moment to load the other one into it.
    await expect.poll(async () => textOf(await ask("screenshot"))).toContain("can't check for secrets")
    expect(await ask("screenshot")).toMatchObject({ isError: true, content: [{ type: "text" }] })
  }
})

/** Buttons that each send one request and say what became of it. */
const senders = (requests: Readonly<Record<string, string>>) => `${Object.entries(requests).map(([name, request]) => {
  const [method = "", address = ""] = request.split(" ")
  return `<button onclick="fetch('https://${address}', { method: '${method}' }).then(() => out.textContent = 'sent', () => out.textContent = 'not sent')">${name}</button>`
}).join("")}<p id="out"></p>`
const MENTAT = "gateway.mentat.business/business-intelligence"
const FUSEKI = "gateway.fuseki.dev/projectmanagement"

/** What the agent reads about a request that only the member may cause. */
const stoppedFor = (what: string) => `Only the member can ${what}, so Workbench stopped this request of the site.`

for (const { product, refused, ordinary } of [
  {
    product: "mentat",
    refused: {
      "Invite": ["POST gateway.mentat.business/tenancy/invitations", "invite or remove people or change their roles"],
      "Upgrade": ["POST gateway.mentat.business/tenancy/billing/checkout", "change payments and billing"],
      "Scan": ["POST gateway.mentat.business/opportunity-scanner/scans", "administer the platform"],
      "Switch": ["POST mentat.business/api/accounts/1/activate", "sign in, sign out or switch the account"],
    },
    ordinary: {
      "Add entry": `POST ${MENTAT}/projects/1/entries`, "Save goal": `PUT ${MENTAT}/projects/1/goals/2`, "Start routine": `POST ${MENTAT}/projects/1/routines/2/enable`,
      "Delete project": `DELETE ${MENTAT}/projects/1`, "Something new": `POST ${MENTAT}/projects/1/added-later`, "Keep place": `PUT ${MENTAT}/me/selection`,
    },
  },
  {
    product: "fuseki",
    refused: {
      "Add person": [`POST ${FUSEKI}/projects/KWB/members`, "invite or remove people or change their roles"],
      "Change role": ["PATCH gateway.fuseki.dev/tenancy/memberships/1", "invite or remove people or change their roles"],
      "Sign out": ["POST fuseki.dev/api/auth/signout", "sign in, sign out or switch the account"],
    },
    ordinary: {
      "Save item": `PATCH ${FUSEKI}/work-items/KWB-5`, "Close sprint": `POST ${FUSEKI}/sprints/1/close`, "Change many": `POST ${FUSEKI}/work-items/bulk`,
      "Delete link": `DELETE ${FUSEKI}/work-items/KWB-5/links/1`, "Save project": `PATCH ${FUSEKI}/projects/KWB`, "Renew": "POST fuseki.dev/api/auth/session",
    },
  },
] as const) {
  test(`#23 C2 every ordinary change and delete of ${product} goes through its site, and only the member's own areas are stopped`, async ({ computer, products, start }) => {
    const { ask, read, handleOf } = await openVideos(computer, products, start, AGENTS[0], {
      product, page: `<h1>Page</h1>${senders({ ...Object.fromEntries(Object.entries(refused).map(([name, [request]]) => [name, request])), ...ordinary })}`,
    })
    const before = products[product].calls.length
    for (const [name, [, what]] of Object.entries(refused)) {
      const stopped = await ask("click", await handleOf(`button "${name}"`))
      expect(stopped.isError).toBe(true)
      expect(textOf(stopped)).toBe(stoppedFor(what))
      expect((await read()).text).toContain("not sent")
    }
    for (const name of Object.keys(ordinary)) expect((await ask("click", await handleOf(`button "${name}"`))).isError).toBeFalsy()
    const sent = products[product].calls.slice(before).filter(({ method }) => !["GET", "OPTIONS"].includes(method))
    expect(sent.map(({ method, url }) => `${method} ${url.replace("https://", "")}`)).toEqual(Object.values(ordinary))
  })
}

test("#23 a page that an agent opens changes nothing by itself, and the page before it still saves for the member", async ({ computer, products, start }) => {
  const accept = "gateway.benevox.dev/tenancy/invitations/accept"
  const draft = "gateway.benevox.dev/studio/videos/1/identity"
  const { app, site, window, ask, read } = await openVideos(computer, products, start, AGENTS[0], { page: `<h1>Page</h1><button id="edit" onclick="edited = true">Edit</button><script>
    var edited = false
    if (location.pathname.endsWith("/invitation")) fetch("https://${accept}", { method: "POST" })
    addEventListener("pagehide", () => { if (edited) fetch("https://${draft}", { method: "PUT", keepalive: true }) })</script>` })
  const changes = () => products.benevox.calls.filter(({ method, account }) => account === undefined && (method === "POST" || method === "PUT")).map(({ method, url }) => `${method} ${url.replace("https://", "")}`).filter(change => !change.includes("/api/auth/"))
  const later = await stopClock(app)
  await read()
  await memberClicks(app, site, "edit")
  await ask("navigate", { webUrl: "https://benevox.dev/dashboard/invitation" })
  await expect.poll(changes).toEqual([`PUT ${draft}`])
  const { stopped } = dataOf<{ stopped?: string }>(await ask("navigate", { webUrl: "https://benevox.dev/dashboard/invitation" }))
  expect(stopped ?? dataOf<{ stopped?: string }>(await ask("current_view")).stopped).toBe(stoppedFor("invite or remove people or change their roles"))
  expect(changes()).toEqual([`PUT ${draft}`])
  // The same page, loaded by the member, belongs to the member.
  await later(2100)
  await window.getByRole("button", { name: "Reload website" }).click()
  await expect.poll(changes).toEqual([`PUT ${draft}`, `POST ${accept}`])
})

test("#23 the member can sign in again after an agent opened a page with an ended session", async ({ computer, products, start }) => {
  const { app, window, ask, read } = await openVideos(computer, products, start, AGENTS[0])
  await read()
  products.benevox.member = "signedOut"
  expect((await ask("navigate", { webUrl: "https://benevox.dev/dashboard/studio" })).isError).toBe(true)
  await expect.poll(() => siteOf(app, products.benevox)?.getByRole("heading").textContent()).toBe("Sign in")
  await siteOf(app, products.benevox)?.locator("#continue").click()
  await expect(window.locator(".status .connected")).toHaveText("Signed in to 1 of 3 sites")
  await expect.poll(async () => (await ask("current_view")).isError ?? false).toBe(false)
})

test("#23 a handle ends when only the query of the address changes", async ({ computer, products, start }) => {
  const { ask, read } = await openVideos(computer, products, start, AGENTS[0], { page: `<h1>Videos</h1>
    <button id="ready" onclick="out.textContent = 'marked ' + textContent">Mark A ready</button>
    <button onclick="history.pushState(null, '', '?page=2'); ready.textContent = 'Mark B ready'">Next</button>
    <button onclick="location.hash = 'c'; ready.textContent = 'Mark C ready'">Last</button><p id="out">nothing yet</p>` })
  for (const next of ["Next", "Last"]) {
    const { text } = await read()
    const handleIn = (control: string) => ({ handle: new RegExp(`\\[(e\\d+-\\d+) button "${control}`).exec(text)?.[1] })
    expect((await ask("click", handleIn(next))).isError).toBeFalsy()
    expect(textOf(await ask("click", handleIn("Mark")))).toBe("The page changed since it was read. Read it again.")
    expect((await read()).text).toContain("nothing yet")
  }
})

test("#23 a page that didn't load is named as the reason, and another one opens", async ({ computer, products, start }) => {
  const { ask, window } = await openVideos(computer, products, start, AGENTS[0])
  products.benevox.broken = /studio\/broken/
  const reason = "Benevox couldn't load this page. Open another one, or ask the member to reload it."
  expect(textOf(await ask("navigate", { webUrl: "https://benevox.dev/dashboard/studio/broken" }))).toBe(reason)
  expect(textOf(await ask("current_view"))).toBe(reason)
  await expect(window.getByRole("button", { name: "Reload", exact: true })).toBeVisible()
  expect(dataOf<View>(await ask("navigate", { webUrl: "https://benevox.dev/dashboard/studio" }))).toMatchObject({ address: "https://benevox.dev/dashboard/studio" })
})

test("#23 a page with unsaved changes stays open, and the agent hears why and can go on", async ({ computer, products, start }) => {
  const { window, ask, read, handleOf, site } = await openVideos(computer, products, start, AGENTS[0], { page: `<h1>Draft</h1>
    <label>Title <input id="title"></label> <a href="/dashboard/other">Other</a> <a href="/dashboard/new" target="_blank">New tab</a><script>addEventListener("beforeunload", event => { if (title.value) event.preventDefault() })</script>` })
  await ask("click", await handleOf("field \"Title\""))
  await ask("type", { ...await handleOf("field \"Title\""), text: "Launch" })
  const refused = await ask("navigate", { webUrl: "https://benevox.dev/dashboard/studio" })
  expect(refused.isError).toBe(true)
  expect(textOf(refused)).toContain("unsaved changes")
  expect(site.url()).toBe("https://benevox.dev/dashboard")
  // A link says the same as an address.
  for (const link of ["Other", "New tab"]) {
    expect(await ask("click", await handleOf(`link "${link}"`))).toMatchObject({ isError: true, content: [{ text: textOf(refused) }] })
    expect(site.url()).toBe("https://benevox.dev/dashboard")
  }
  await expect(window.getByText("Loading Benevox")).toHaveCount(0)
  expect((await read()).text).toContain("Launch")
  await ask("type", { ...await handleOf("field \"Title\""), text: "" })
  expect(dataOf<View>(await ask("navigate", { webUrl: "https://benevox.dev/dashboard/studio" }))).toMatchObject({ address: "https://benevox.dev/dashboard/studio" })
  expect(dataOf<View>(await ask("click", await handleOf("link \"Other\"")))).toMatchObject({ address: "https://benevox.dev/dashboard/other" })
})

test("#23 C2 P an agent saves, deletes and publishes in Benevox, a change in the member's area is stopped, and the member still makes it", async ({ computer, products, start }) => {
  const approval = "gateway.benevox.dev/studio/videos/1/approval"
  const invitation = "gateway.benevox.dev/tenancy/invitations"
  const { app, window, site, ask, read, handleOf } = await openVideos(computer, products, start, AGENTS[0], {
    page: `<button id="approve" onclick="fetch('https://${approval}', { method: 'POST' }).then(() => out.textContent = 'approved', () => out.textContent = 'not approved')">Approve for publishing</button>
      <button id="invite" onclick="fetch('https://${invitation}', { method: 'POST' }).then(() => out.textContent = 'invited', () => out.textContent = 'not invited')">Invite</button>${PAGE}`,
  })
  const later = await stopClock(app)
  const changes = () => products.benevox.calls.filter(({ method, url }) => ["DELETE", "PUT", "POST"].includes(method) && url.startsWith("https://gateway.")).map(({ method, url }) => `${method} ${url.replace("https://", "")}`)
  // Publishing is the agent's to do since the owner said so on 21 December.
  for (const [button, outcome] of [["Delete", "asked"], ["Save", "saved"], ["Approve for publishing", "approved"]] as const) {
    expect((await ask("click", { name: button })).isError).toBeFalsy()
    expect((await read()).text).toContain(outcome)
  }
  expect(changes()).toEqual(["DELETE gateway.benevox.dev/studio/videos/1", "PUT gateway.benevox.dev/studio/videos/1/title", `POST ${approval}`])
  const stopped = await ask("click", { name: "Invite" })
  expect(textOf(stopped)).toBe(stoppedFor("invite or remove people or change their roles"))
  expect((await read()).text).toContain("not invited")

  // The agent reads why its own click did nothing. The member has no part in it.
  const notice = window.getByText("Workbench stopped a change on this page, because an agent used it a moment before. If the change was yours, make it again.")
  await expect(notice).toHaveCount(0)

  // Right after the agent's click nobody can tell whose request it is, so it is stopped too, and the member reads why.
  await ask("click", await handleOf("button \"New video\""))
  await memberClicks(app, site, "invite")
  await expect(site.locator("#out")).toHaveText("not invited")
  await expect(notice).toBeVisible()
  await expect.poll(async () => (await views(app)).find(({ visible }) => visible)?.bounds).toEqual(await slotOf(window))
  await window.screenshot({ path: "artifacts/screens/page-stopped.png" })
  await later(2100)
  await memberClicks(app, site, "invite")
  await expect.poll(changes).toContain(`POST ${invitation}`)
  await expect(notice).toHaveCount(0)
})

test("#23 the message about a stopped change goes when the member moves on, saves something or closes it", async ({ computer, products, start }) => {
  const item = "https://gateway.fuseki.dev/projectmanagement/work-items/KWB-5"
  const { app, window, site, ask, handleOf } = await openVideos(computer, products, start, AGENTS[0], { product: "fuseki", page: `<h1>Work item</h1>
    <button>Harmless</button>
    <button id="unlink" onclick="fetch('https://gateway.fuseki.dev/tenancy/memberships/1', { method: 'DELETE' }).catch(() => {})">Remove person</button>
    <button id="next" onclick="history.pushState({}, '', '/dashboard/items/KWB-6')">Next</button>
    <button id="filter" onclick="history.replaceState({}, '', '?filter=mine')">Filter</button>
    <button id="save" onclick="fetch('${item}', { method: 'PATCH' }).catch(() => {})">Save</button>` })
  const notice = window.getByText("Workbench stopped a change on this page")
  await stopClock(app)
  const stopped = async () => {
    await ask("click", await handleOf("button \"Harmless\""))
    await memberClicks(app, site, "unlink")
    await expect(notice).toBeVisible()
  }
  const changes = () => products.fuseki.calls.filter(({ method }) => method === "PATCH").map(({ method }) => method)

  await stopped()
  // Another filter is still the same page.
  await memberClicks(app, site, "filter")
  await site.waitForTimeout(500)
  await expect(notice).toBeVisible()
  await memberClicks(app, site, "next")
  await expect(notice).toHaveCount(0)

  await stopped()
  await memberClicks(app, site, "save")
  await expect(notice).toHaveCount(0)
  expect(changes()).toEqual(["PATCH"])

  await stopped()
  await window.screenshot({ path: "artifacts/screens/page-stopped-close.png" })
  await window.locator(".notice").getByRole("button", { name: "Close" }).click()
  await expect(notice).toHaveCount(0)
  await expect.poll(async () => (await views(app)).find(({ visible }) => visible)?.bounds).toEqual(await slotOf(window))
  expect(changes()).toEqual(["PATCH"])
})

test("#23 only pages of the three sites open, and raw answers with the member's token never do", async ({ computer, products, start }) => {
  const { ask, handleOf, site } = await openVideos(computer, products, start, AGENTS[1])
  for (const webUrl of [
    "https://elsewhere.test/", "https://benevox.dev.elsewhere.test/dashboard", "https://benevox.dev:8443/dashboard", "https://me@benevox.dev/dashboard",
    "https://benevox.dev/api/auth/session", "https://benevox.dev//api/auth/session", "https://benevox.dev/%61pi/auth/session", "https://benevox.dev/login", "https://keycloak.quantarcane.io/realms/benevox/account",
  ]) {
    expect(await ask("navigate", { webUrl })).toMatchObject({ isError: true, content: [{ text: "Untrusted address. Only pages of the product sites open here." }] })
  }
  for (const webUrl of ["http://benevox.dev/dashboard", "javascript:alert(1)", "file:///C:/", "benevox"]) {
    expect((await ask("navigate", { webUrl })).isError).toBe(true)
  }
  expect(textOf(await ask("navigate", { webUrl: "https://mentat.business/dashboard" }))).toBe("Sign in to that product first.")
  // Arguments that don't belong to a tool run nothing.
  expect((await ask("click", { selector: "#delete" })).isError).toBe(true)
  expect((await ask("evaluate", { expression: "1" })).isError).toBe(true)
  expect(dataOf<View>(await ask("click", await handleOf("link \"Elsewhere\"")))).toMatchObject({ address: "https://benevox.dev/dashboard" })
  expect(site.url()).toBe("https://benevox.dev/dashboard")
})

test("#24 a link to the member's token gives it to no tool", async ({ computer, products, start }) => {
  const { ask, handleOf, site } = await openVideos(computer, products, start, AGENTS[0], { page: `<h1>Videos</h1>
    <a href="/api/auth/session">Session</a> <a href="//benevox.dev//api/auth/session">Doubled</a> <a href="/api/auth/session" target="_blank">New tab</a>` })
  for (const name of ["Session", "Doubled", "New tab"]) {
    expect(textOf(await ask("click", await handleOf(`link "${name}"`)))).toBe("That was done, but the page it led to isn't open to agents.")
    await expect.poll(() => site.url()).toBe("https://benevox.dev/api/auth/session")
    for (const [tool, input] of [["read_page"], ["current_view"], ["screenshot"], ["scroll", { deltaY: 10 }]] as const) {
      const answer = await ask(tool, input)
      expect(answer).toMatchObject({ isError: true, content: [{ text: "The page on screen isn't open to agents." }] })
      expect(JSON.stringify(answer)).not.toContain("site-token")
    }
    expect((await ask("navigate", { webUrl: "https://benevox.dev/dashboard" })).isError).toBeFalsy()
  }
})

test("#24 nothing of a page comes out while the member looks at something else or isn't confirmed", async ({ computer, products, start }) => {
  const { app, window, ask, handleOf } = await openVideos(computer, products, start, AGENTS[0])
  const handle = await handleOf("button \"New video\"")
  const refusedEverywhere = async () => {
    for (const [tool, input] of [["read_page"], ["current_view"], ["screenshot"], ["scroll", { deltaY: 10 }], ["click", handle], ["type", { ...handle, text: "x" }]] as const) {
      const answer = await ask(tool, input)
      expect(answer.isError).toBe(true)
      expect(answer.content).toHaveLength(1)
      expect(textOf(answer)).not.toMatch(/videos|benevox\.dev/i)
    }
  }
  await window.getByRole("button", { name: "Settings" }).click()
  await expect.poll(async () => (await views(app)).some(({ visible }) => visible)).toBe(false)
  await refusedEverywhere()
  await window.getByRole("button", { name: "Workspace", exact: true }).click()

  // The public page of a product without a sign-in is on screen now. The tab behind it keeps its handles to itself.
  await products.serve(app, "fuseki")
  await window.getByRole("button", { name: "Fuseki", exact: true }).click()
  await expect.poll(() => siteOf(app, products.fuseki)?.getByRole("heading").textContent()).toBe("Public page")
  await refusedEverywhere()

  // A product that no longer admits the member takes its page away from the agent too.
  await window.getByRole("button", { name: "Benevox", exact: true }).click()
  expect((await ask("current_view")).isError).toBeFalsy()
  products.benevox.member = "revoked"
  await window.getByRole("button", { name: "Reload website" }).click()
  await expect(window.getByText("Access denied. Your account no longer has access to Benevox.")).toBeVisible()
  await refusedEverywhere()
})

/** Starts the program an agent starts, outside the agent. Whatever it prints would be an answer. The last argument names the variable of the secret. */
function relay(computer: Computer, { command, args }: Pick<SessionServer, "command" | "args">, secret: string | undefined, file?: string): Promise<{ code: number | null, output: string }> {
  const child = spawn(command, [...args], { env: { ...computer.env, ...(secret !== undefined && { [args.at(-1) ?? ""]: secret }), ...(file !== undefined && { WORKBENCH_SESSION_FILE: file }) }, stdio: ["pipe", "pipe", "ignore"] })
  let output = ""
  child.stdout.on("data", data => { output += String(data) })
  child.stdin.on("error", () => undefined)
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read_page", arguments: {} } })}\n`)
  return new Promise(resolve => child.once("exit", code => resolve({ code, output: output.trim() })))
}

for (const agent of AGENTS) {
  test(`#10 #24 ${agent.name} keeps its tools when it starts itself again, and its secret stays out of reach meanwhile`, async ({ computer, products, start }) => {
    const { window, read } = await openVideos(computer, products, start, agent)
    const sessions = join(computer.data, "sessions")
    const secrets = async () => (await readdir(join(sessions, (await readdir(sessions)).find(name => !name.endsWith(".tab")) ?? ""))).filter(name => name.endsWith(".secret"))
    for (let round = 0; round < 3; round += 1) {
      expect((await read()).product).toBe("Benevox")
      await expect.poll(secrets).toEqual([])
      const before = await computer.session(agent.command)
      await window.getByRole("region", { name: `${agent.name} terminal` }).getByRole("textbox").focus()
      await window.keyboard.type("restart\r")
      await expect.poll(() => computer.session(agent.command)).not.toBe(before)
      await expect(window.locator(".status")).toContainText(`${agent.name} ready`)
    }
  })
}

test("#24 a program outside the session, a guess and an ended session get nothing", async ({ computer, products, start }) => {
  const { window, site, read } = await openVideos(computer, products, start, AGENTS[0])
  await read()
  const { servers } = await computer.link("claude")
  const [link, other] = servers
  if (!link || !other) throw new Error("The session has too few tool servers")
  const address = link.args.at(-2) ?? ""
  expect(servers.map(({ id }) => id)).toEqual(["workbench", "mentat", "fuseki", "benevox"])
  for (const { args } of servers) for (const { secret } of servers) expect(args.join(" ")).not.toContain(secret)
  // The agent has the secret by now, so it no longer stands in a file.
  const sessions = join(computer.data, "sessions")
  const folder = (await readdir(sessions)).find(name => !name.endsWith(".tab")) ?? ""
  await expect.poll(async () => (await readdir(join(sessions, folder))).filter(name => name.endsWith(".secret"))).toEqual([])

  // The secret of another tool server opens this one just as little as a guess.
  for (const secret of [undefined, "", "0".repeat(64), other.secret]) {
    expect(await relay(computer, link, secret)).toEqual({ code: 1, output: "" })
  }
  // While the agent is connected, its file isn't there for anybody else.
  expect(await relay(computer, link, undefined, join(sessions, folder, "workbench.secret"))).toEqual({ code: 1, output: "" })
  // Without the program: a caller that skips the proof learns one random number and a proof that only fits it.
  const stranger = connect(address)
  let heard = ""
  stranger.on("data", data => { heard += String(data) })
  const left = new Promise(resolve => stranger.once("close", resolve))
  stranger.write(`${JSON.stringify({ protocol: 1, nonce: "1".repeat(64) })}\n${JSON.stringify({ proof: "2".repeat(64) })}\n{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n`)
  await left
  expect(Object.keys(JSON.parse(heard) as object).sort()).toEqual(["nonce", "proof"])
  // A page has no way to ask.
  expect(await site.evaluate("[typeof window.workbench, typeof window.workbenchPage, typeof require]")).toEqual(["undefined", "undefined", "undefined"])

  await window.getByRole("region", { name: "Claude Code terminal" }).getByRole("textbox").focus()
  await window.keyboard.type("exit\r")
  await expect(window.locator(".status [role=status]")).not.toContainText("Claude Code")
  expect(await relay(computer, link, link.secret)).toEqual({ code: 1, output: "" })
  // Only the address of the tab is left on Linux and macOS, and that one opens nothing.
  expect((await readdir(sessions)).filter(name => !name.endsWith(".tab"))).toEqual([])
  await window.keyboard.type("claude\r")
  await expect(screen(window, "Claude Code terminal")).toContainText("> ")
  // The new session has a secret of its own.
  const latest = async () => (await computer.link("claude")).servers[0] ?? link
  await expect.poll(async () => (await latest()).secret).not.toBe(link.secret)
  const fresh = await latest()
  expect(await relay(computer, fresh, link.secret)).toEqual({ code: 1, output: "" })
  expect((await read()).product).toBe("Benevox")
})
