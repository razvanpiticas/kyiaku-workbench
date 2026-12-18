// Stands in for the claude and codex commands. Its state file decides what it answers, and it records every call.
import { spawn } from "node:child_process"
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import { createInterface } from "node:readline"

const [agent, stateFile, ...args] = process.argv.slice(2)
const state = () => JSON.parse(readFileSync(stateFile, "utf8"))
appendFileSync(`${stateFile}.calls`, `${agent} ${args.join(" ")}\n`)
const command = args.join(" ")
const { version, signedIn = false, email = "member@example.test", plugins = [], treg = "none", delayMs = 0, background = false, appServer: hasAppServer = true, ignores = [] } = state()

await new Promise(resolve => setTimeout(resolve, delayMs))
if (background && command === "--version") {
  // Lives on after this command ended and still holds its output.
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"], { detached: true, stdio: ["ignore", "inherit", "inherit"] })
  writeFileSync(`${stateFile}.background`, String(child.pid))
  child.unref()
}
const answer = agent === "claude" ? claude() : await codex()
if (answer.text) process.stdout.write(`${answer.text}\n`)
process.exitCode = answer.code ?? 0

function claude() {
  switch (command) {
    case "--version": return { text: `${version} (Claude Code)` }
    case "auth status --json": return { text: JSON.stringify({ loggedIn: signedIn, ...(signedIn && { email }) }), code: signedIn ? 0 : 1 }
    case "plugin list --json": return { text: JSON.stringify(plugins.map(id => ({ id, version: "5.0.1" }))) }
    case "mcp get treg":
      return treg === "none" ? { code: 1 } : { text: `treg:\n  Status: ${treg === "connected" ? "✔ Connected" : "! Needs authentication"}` }
    default: return { text: `unexpected: ${command}`, code: 64 }
  }
}

async function codex() {
  switch (command) {
    case "--version": return { text: `codex-cli ${version}` }
    case "login status": return { code: signedIn ? 0 : 1 }
    case "plugin list --json": return { text: JSON.stringify({ installed: plugins.map(pluginId => ({ pluginId, version: "5.0.1" })), available: [] }) }
    case "mcp list --json":
      return { text: JSON.stringify(treg === "none" ? [] : [{ name: "treg", enabled: true, auth_status: treg === "connected" ? "o_auth" : "not_logged_in" }]) }
    case "app-server": return hasAppServer ? appServer() : { code: 2 }
    default: return { text: `unexpected: ${command}`, code: 64 }
  }
}

async function appServer() {
  const send = message => process.stdout.write(`${JSON.stringify(message)}\n`)
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method } = JSON.parse(line)
    appendFileSync(`${stateFile}.calls`, `codex app-server ${method}\n`)
    if (ignores.includes(method)) continue
    if (method === "initialize") send({ id, result: {} })
    if (method === "account/read") send({ id, result: { account: state().signedIn ? { type: "chatgpt", email } : null } })
    if (method === "account/login/cancel") send({ id, result: {} })
    if (method === "account/login/start") {
      send({ id, result: { loginId: "login-1", authUrl: "https://auth.openai.com/oauth/authorize?fixture=1" } })
      const finish = setInterval(() => {
        if (!existsSync(`${stateFile}.signed-in`)) return
        clearInterval(finish)
        send({ method: "account/login/completed", params: { loginId: "login-1", success: true } })
      }, 50)
    }
  }
  return {}
}
