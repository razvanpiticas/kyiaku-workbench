// Stands in for Workbench's own tool server in a real agent, without a Workbench. `look_at_moments` waits as it does while
// the founder's project is closed, and `change` is one that an agent asks about first.
// Started with a file that gets a line for everything that happens, how long to wait, and how often the project is closed.
import { appendFileSync } from "node:fs"

import { Server } from "@modelcontextprotocol/server"
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio"

const [events, waitMs, closed] = process.argv.slice(2)
const happened = event => appendFileSync(events, `${event}\n`)
const inputSchema = { type: "object", properties: {} }
let looks = 0

const server = new Server({ name: "workbench", version: "1" }, { capabilities: { tools: {} } })
server.setRequestHandler("tools/list", () => {
  happened("listed")
  return { tools: [
    { name: "look_at_moments", description: "Shows the picture.", inputSchema, annotations: { readOnlyHint: true, openWorldHint: false } },
    { name: "change", description: "Changes something.", inputSchema, annotations: { readOnlyHint: false, destructiveHint: true } },
  ] }
})
server.setRequestHandler("tools/call", async ({ params: { name } }) => {
  happened(`called ${name}`)
  looks += name === "look_at_moments" ? 1 : 0
  const waits = name === "look_at_moments" && looks <= Number(closed)
  if (waits) await new Promise(resolve => { setTimeout(resolve, Number(waitMs)) })
  happened(`answered ${name}`)
  return { content: [{ type: "text", text: JSON.stringify(waits ? { status: "ProjectClosed", next: "Call this again." } : { status: "Done" }) }] }
})
await server.connect(new StdioServerTransport())
