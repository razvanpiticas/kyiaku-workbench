import { randomUUID } from "node:crypto"
import { readdir, stat } from "node:fs/promises"
import { basename, join } from "node:path"

import type { LinkEvent, PersonToolsState } from "@workbench/contracts"

import { INSTALLED_VIDEO_TOOLS_HOOK, VideoToolsHost } from "../fixtures/video-tools-host.ts"
import { EditorPage, sentAway, watchRequests } from "./editor-page.ts"
import { expect, openSettings, row, siteOf, test } from "./workbench.ts"

/** Uses locally licensed media only. CI tests the controller and the matte calculations with small fixtures. */
const clip = process.env["WORKBENCH_PERSON_CLIP"]
const photo = process.env["WORKBENCH_PERSON_PHOTO"]
const projectId = randomUUID()
const LIMIT = 300_000

interface Trial {
  readonly told: LinkEvent[]
  ask(name: string, input: object): Promise<unknown>
}

test.use({ before: INSTALLED_VIDEO_TOOLS_HOOK })

test("the founder approves the signed downloads, keeps a cut-out and can remove just the tools", async ({ computer, products, start }) => {
  test.skip(!clip || !photo, "Set WORKBENCH_PERSON_CLIP and WORKBENCH_PERSON_PHOTO to local test files.")
  if (!clip || !photo) return
  test.setTimeout(LIMIT * 3)
  const host = await VideoToolsHost.installed(computer.data)
  if (!host) throw new Error("Run pnpm video-tools and pnpm person-tools on this computer first.")
  try {
    await host.offerPeople()
    products.benevox.member = "member"
    products.benevox.page = "<h1>People</h1><button id='give'>Go</button>"
    const chosen = join(computer.home, "chosen")
    const { app, window } = await start({ ...host.env, WORKBENCH_FILE_WINDOW: chosen })
    await watchRequests(app)
    await products.serve(app, "benevox")
    await window.getByRole("button", { name: "Set up later" }).click()
    await window.getByRole("button", { name: "Benevox", exact: true }).click()
    await expect.poll(() => siteOf(app, products.benevox)?.getByRole("heading").textContent()).toBe("People")
    const site = siteOf(app, products.benevox)
    if (!site) throw new Error("Benevox has no view")
    const page = await EditorPage.of(site, chosen)
    await page.ask("hello")
    await page.ask("page.knows", { abilities: ["scenes"] })
    const standing = () => page.ask<PersonToolsState>("person.standing")
    const press = async (name: string, input: object) => {
      await site.evaluate(({ name, input }) => {
        const button = document.querySelector("button")
        if (!button) throw new Error("No button")
        button.textContent = "Go"
        button.onclick = () => {
          void (window as unknown as Trial).ask(name, input).then(value => {
            button.textContent = value ? "Asked" : "Refused"
          })
        }
      }, { name, input })
      await site.getByRole("button").click()
      await expect(site.getByRole("button")).toHaveText("Asked")
    }
    expect(await standing()).toMatchObject({ clips: "Missing", photographs: "Missing" })
    await press("person.install", { photographs: true })
    await expect.poll(standing, { timeout: LIMIT }).toMatchObject({ clips: "Ready", photographs: "Ready" })
    const completed = []
    for (const source of [clip, photo]) {
      const fileId = await page.pick(source, "PictureOrClip")
      const id = randomUUID()
      const progress = () => site.evaluate(id => (window as unknown as Trial).told.findLast(event => event.kind === "person" && event.id === id), id)
      await press("person.cutOut", { projectId, id, fileId, to: "people" })
      await expect.poll(async () => {
        const event = await progress()
        if (event?.kind !== "person") return undefined
        if (event.status === "Failed") throw new Error(`Could not cut out ${basename(source)}. ${event.why}`)
        return event.status
      }, { timeout: LIMIT }).toBe("Completed")
      const last = await progress()
      if (last?.kind !== "person" || !last.file) throw new Error("The new file did not reach the page.")
      expect(last.fileName).toBe(basename(source))
      expect(last.file.kind).toBe(source === clip ? "Video" : "Picture")
      expect(last.path).toMatch(source === clip ? /^people\/.+, cut out\.webm$/ : /^people\/.+, cut out\.png$/)
      expect(await page.read("recording/" + last.file.id)).toBe(last.file.sizeBytes)
      completed.push(last.file)
    }
    expect(await sentAway(app)).toEqual([])
    await openSettings(window)
    const tools = row(window, "person-tools")
    await tools.getByRole("button", { name: "Remove" }).click()
    await tools.getByRole("region", { name: "Remove the tools for cutting people out?" }).getByRole("button", { name: "Remove" }).click()
    await expect(tools).toHaveCount(0)
    for (const file of completed) {
      const local = join(computer.data, "video", "made", file.fingerprint.slice(0, 16), file.fingerprint)
      expect((await stat(local)).size).toBe(file.sizeBytes)
    }
    expect(await readdir(join(computer.data, "video", "person", "making"))).toEqual([])
    await page.ask("projects.deleted", { projectId })
    expect(await readdir(join(computer.data, "video", "made"))).toEqual([])
  } finally {
    await host.stop()
  }
})
