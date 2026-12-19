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
const answer = agent === "claude" ? await claude() : await codex()
if (answer.text) process.stdout.write(`${answer.text}\n`)
process.exitCode = answer.code ?? 0

async function claude() {
  switch (command) {
    case "": return session("Claude Code", process.env.CLAUDE_CONFIG_DIR)
    case "auth login --claudeai":
    case "auth login --console":
    case "auth login --sso": return signIn()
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
    case "--no-daemon": return session("Codex", process.env.CODEX_HOME)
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

/** Like the real command: prints where to sign in, waits for a code or the browser, and only then keeps the account. */
async function signIn() {
  process.stdout.write("If the browser didn't open, visit:\r\n\x1b]8;;https://claude.ai/oauth/authorize?fixture=1\x07https://claude.ai/oauth/authorize?fixture=1\x1b]8;;\x07\r\nPaste code here if prompted > ")
  const lines = createInterface({ input: process.stdin })
  const code = await new Promise(resolve => {
    lines.once("line", resolve)
    const browser = setInterval(() => existsSync(`${stateFile}.signed-in`) && resolve("browser"), 50)
    browser.unref()
  })
  lines.close()
  if (code !== "browser" && code !== "good-code") return { text: "Login failed: invalid code", code: 1 }
  writeFileSync(stateFile, JSON.stringify({ ...state(), signedIn: true }))
  return { text: "Login successful." }
}

/** An interactive session that says where it runs and answers simple lines. */
async function session(name, profile) {
  const terminal = `${process.stdout.isTTY ? process.env.TERM : "no terminal"}`
  process.stdout.write(`${name} ${version}\r\naccount ${email}\r\nprofile ${profile}\r\nfolder ${process.cwd()}\r\nterminal ${terminal}\r\n`)
  writeFileSync(`${stateFile}.session`, String(process.pid))
  // Reads single keys like a real agent. Node notices a new window size on Windows only in this mode.
  const lines = createInterface({ input: process.stdin, output: process.stdout, terminal: true, prompt: "> " })
  process.stdin.on("keypress", (_text, { name: key }) => {
    if (key === "escape") process.stdout.write("\r\nyou pressed Escape\r\n> ")
  })
  lines.prompt()
  for await (const line of lines) {
    const [word, argument] = line.trim().split(" ")
    if (word === "exit") {
      lines.close()
      process.stdin.destroy()
      return { code: Number(argument ?? 0) }
    }
    if (word === "columns") process.stdout.write(`columns ${process.stdout.getWindowSize()[0]}\r\n`)
    else if (word === "env") process.stdout.write(`${argument}=${process.env[argument] ?? "unset"}\r\n`)
    else if (word === "flood") for (let index = 0; index < Number(argument); index += 1) process.stdout.write(`line ${index} ${"x".repeat(60)}\r\n`)
    else process.stdout.write(`you said ${line}\r\n`)
    lines.prompt()
  }
  return {}
}
