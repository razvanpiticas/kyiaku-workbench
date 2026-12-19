import { readFile } from "node:fs/promises"
import { parseArgs } from "node:util"

import { agentUseSchema, metricSchema, SETUP_STAGE, SETUP_STAGES, type SetupStage } from "@workbench/contracts"
import type { z } from "zod"

import { aggregate, percentOf, type LastSteps, type Share } from "./application/measures.ts"
import { weekOf } from "./domain/week.ts"

const USAGE = "pnpm usage [--week 2026-12-14] <events.jsonl> [agent-uses.jsonl]"

const STAGE_LABEL: Readonly<Record<SetupStage | "unknown", string>> = {
  [SETUP_STAGE.opened]: "setup opened",
  [SETUP_STAGE.agentInstalled]: "agent installed",
  [SETUP_STAGE.agentReady]: "agent ready",
  unknown: "unknown",
}

/**
 * Reads one JSON value from each line. A line that isn't what it should be ends the report, because it would falsify it.
 * Windows PowerShell puts a byte order mark before the first one.
 */
async function readLines<Value>(file: string | undefined, schema: z.ZodType<Value>): Promise<Value[]> {
  if (file === undefined) return []
  const lines = (await readFile(file, "utf8")).replace(/^\uFEFF/, "").split(/\r?\n/)
  return lines.flatMap((line, index) => {
    if (line === "") return []
    const value = schema.safeParse(parse(line))
    if (!value.success) throw new Error(`Line ${index + 1} of ${file} isn't valid`)
    return [value.data]
  })
}

function parse(line: string): unknown {
  try {
    return JSON.parse(line)
  } catch {
    // The schema refuses it.
    return undefined
  }
}

function shareText(share: Share | undefined, group: string): string {
  return share ? `${percentOf(share)}% (${share.count} of ${share.of} ${group})` : "No data"
}

function stepsText(steps: LastSteps | undefined): string {
  if (!steps) return "No data"
  return ([...SETUP_STAGES, "unknown"] as const).flatMap(stage => {
    const count = steps[stage]
    return count === undefined ? [] : [`${STAGE_LABEL[stage]} ${count}`]
  }).join(", ")
}

function weekFrom(text: string | undefined): string {
  const day = text === undefined ? new Date() : new Date(text)
  if (Number.isNaN(day.getTime())) throw new Error(`${text} isn't a date`)
  return weekOf(day)
}

const { values, positionals } = parseArgs({ options: { week: { type: "string" } }, allowPositionals: true })
const [events, agentUses, extra] = positionals
if (events === undefined || extra !== undefined) throw new Error(`Usage: ${USAGE}`)

const week = weekFrom(values.week)
const measures = aggregate({
  week,
  events: await readLines(events, metricSchema),
  agentUses: await readLines(agentUses, agentUseSchema),
})
console.log(`Week from ${week} (UTC)
Weekly use of Workbench    ${shareText(measures.weeklyUse, "agent users")}
Reached a first session    ${shareText(measures.firstSession, "new installations")}
Last setup step without it ${stepsText(measures.lastStep)}
Changes shown in place     ${shareText(measures.shownInPlace, "writing runs")}`)
