import { AGENTS } from "../e2e/agent-session.ts"
import { openProduct, openRoutines, routineList, rowOf } from "../e2e/routines.ts"
import { expect, test } from "../e2e/workbench.ts"
import { LIVE_PRODUCTS } from "./accounts.ts"
import { answerOf, OWN, refuseServiceWrites, signInTo, siteOf, type Ask } from "./steps.ts"

test.use({ network: true })

/** The routines that come with every project or channel, and the tool that ends a run of one. */
const SHIPPED: Readonly<Record<string, { readonly names: readonly string[], readonly end: string, readonly headline?: string }>> = {
  mentat: { names: ["Heartbeat", "Nightly distiller", "Nightly linker"], end: "end_run" },
  fuseki: { names: ["Weekly distiller", "Weekly linker"], end: "complete_change_set" },
  benevox: { names: ["Nightly distiller", "Nightly linker"], end: "end_run", headline: "A Workbench test ran this" },
}

for (const product of LIVE_PRODUCTS) {
  test(`Every kind of routine: each that ${product.label} ships runs here with its own instructions, and files its report`, async ({ computer, start }) => {
    const { names, end, headline } = SHIPPED[product.id] ?? { names: [], end: "" }
    expect(names).not.toEqual([])
    // A small client plays the agent: it ends each run at once and changes nothing else.
    const [claude] = AGENTS
    await computer.install("claude", { version: claude.version, signedIn: true, work: "held" })
    const { app, window } = await start()
    // Only the starts of routines pass.
    await refuseServiceWrites(app, [product], /\/routine-runner\/(contact|routines\/[\w-]+\/starts|starts\/[\w-]+\/(begin|end))$/)
    await window.getByRole("button", { name: "Set up later" }).click()
    await signInTo(app, window, [product])
    await openRoutines(window)
    await openProduct(window, product.label)
    const rows = routineList(window).getByRole("listitem")
    await expect(rows.first()).toBeVisible({ timeout: 45_000 })
    const labels = await rows.evaluateAll(elements => elements.map(element => element.getAttribute("aria-label") ?? ""))
    const scopes = labels.flatMap(label => label.endsWith(` · ${names[0]}`) ? [label.slice(0, -(names[0]?.length ?? 0))] : []).filter(start => names.every(name => labels.includes(start + name)))
    // A project that the live tests made comes first.
    const scope = scopes.find(start => start.includes(OWN)) ?? scopes[0]
    if (scope === undefined) throw new Error(`Nothing of this login has every routine that ${product.label} ships`)

    for (const [index, name] of names.entries()) {
      const row = rowOf(window, scope + name)
      await row.getByRole("button", { name: "Run now" }).click()
      await expect(row.locator(".state")).toHaveText(/^Running since/, { timeout: 45_000 })
      await expect.poll(async () => (await computer.work("claude")).length, { timeout: 45_000 }).toBe(index + 1)
      const { prompt, folder } = (await computer.work("claude"))[index] ?? { prompt: "", folder: "" }
      expect(prompt).toContain(`You run the routine "${name}"`)
      const [, member = "", run] = /The run is open: (runId|changeSetId) ([0-9a-f-]{36})\./.exec(prompt) ?? []
      expect(run).toBeDefined()
      // Mentat ends a run in its project, and names that in the first line.
      const [, projectId] = /^You run the routine .* \(projectId ([0-9a-f-]{36})\) in /.exec(prompt) ?? []
      const ask: Ask = (tool, input) => computer.ask("claude", tool, input, folder)
      await answerOf(ask(`${product.id}_${end}`, { request: { [member]: run, ...(projectId !== undefined && { projectId }), outcome: "Completed", summary: `A Workbench test started ${name} and ended it at once.`, ...(headline !== undefined && { headline }) } }))
      await computer.release("claude", folder)
      await expect(row.locator(".state")).not.toHaveText(/^Running/, { timeout: 45_000 })
      await expect(row).toContainText("Completed")
      test.info().annotations.push({ type: `run in ${product.label}`, description: `${name} ${run}` })
      if (index < names.length - 1) continue
      await row.getByRole("button", { name: "Open report" }).click()
      await expect.poll(async () => (await siteOf(app, product)).url(), { timeout: 45_000 }).toContain(run)
    }
  })
}
