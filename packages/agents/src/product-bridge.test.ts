import { expect, test } from "vitest"

import { reachesServer } from "./product-bridge.ts"

const ORIGINS = ["https://mcp.mentat.business", "https://mcp.fuseki.dev"]
const program = (args: string[], env: Record<string, string> = {}, command = "npx") => ({ command, args, env })

test.each([
  ["its own argument", program(["-y", "mcp-remote", "https://mcp.fuseki.dev/mcp"])],
  ["a longer argument", program(["-c", "npx mcp-remote 'https://mcp.mentat.business/mcp' --debug"], {}, "sh")],
  ["an option", program(["--url=HTTPS://MCP.FUSEKI.DEV:443/mcp"])],
  ["a name with its final dot", program(["https://mcp.fuseki.dev./mcp"])],
  ["a variable", program(["bridge.js"], { MCP_URL: "https://mcp.fuseki.dev" }, "node")],
])("a program that gets the address as %s reaches the product", (_how, server) => {
  expect(reachesServer(server, ORIGINS)).toBe(true)
})

test.each([
  "https://mcp.fuseki.dev.example.test/mcp", "https://notmcp.fuseki.dev/mcp", "https://eu.mcp.fuseki.dev/mcp", "https://mcpxfuseki.dev/mcp", "https://treg.to/mcp/", "fuseki",
])("a program that gets %s doesn't", address => {
  expect(reachesServer(program(["mcp-remote", address]), ORIGINS)).toBe(false)
})
