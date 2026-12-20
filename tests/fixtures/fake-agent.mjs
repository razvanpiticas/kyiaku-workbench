// Stands in for the claude and codex commands. Its state file decides what it answers, and it records every call.
import { spawn, spawnSync } from "node:child_process"
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import { readdir, readFile, rename, rm } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import { createInterface } from "node:readline"

import { fakeTools } from "./fake-tools.mjs"
import { runInteractive, runReal } from "./real-agent.mjs"

const [agent, stateFile, ...args] = process.argv.slice(2)
/** The version after an update. */
const UPDATED = "2.2.0"
/** Questions that a round already took. On Windows two renames of the same file can both succeed. */
const taking = new Set()
const state = () => JSON.parse(readFileSync(stateFile, "utf8"))
appendFileSync(`${stateFile}.calls`, `${agent} ${args.join(" ")}\n`)
const command = args.join(" ")
const { version, signedIn = false, email = "member@example.test", holds = false, background = false, updates = false, appServer: hasAppServer = true, ignores = [], real, interactive = false } = state()

if (holds) {
  appendFileSync(`${stateFile}.held`, `${process.pid}\n`)
  await released()
}
if (background && command === "--version") {
  // Lives on after this command ended and still holds its output.
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"], { detached: true, stdio: ["ignore", "inherit", "inherit"] })
  writeFileSync(`${stateFile}.background`, String(child.pid))
  child.unref()
}
const tools = fakeTools(agent, stateFile)
// Only the real program knows which tool servers its profile and plugins hold.
const LISTS = ["plugin list --json", "mcp list --json"]
const answer = real && LISTS.includes(command) ? listed() : agent === "claude" ? await claude() : await codex()
if (answer.text) process.stdout.write(`${answer.text}\n`)
process.exitCode = answer.code ?? 0

async function released() {
  while (!existsSync(`${stateFile}.released`)) await new Promise(resolve => setTimeout(resolve, 50))
}

function listed() {
  const { status, stdout } = spawnSync(real, args, { encoding: "utf8", windowsHide: true })
  return { text: stdout.trim(), code: status ?? 1 }
}

async function claude() {
  if (args[0] === "--mcp-config" && updates && JSON.parse(readFileSync(args[3], "utf8")).env?.DISABLE_AUTOUPDATER !== "1") setTimeout(replaceProgram, 500)
  if (args[0] === "--mcp-config" && interactive) return realSession()
  if (args[0] === "--mcp-config") return session("Claude Code", process.env.CLAUDE_CONFIG_DIR, claudeServer())
  switch (command) {
    case "auth login --claudeai":
    case "auth login --console":
    case "auth login --sso": return signIn()
    case "--version": return { text: `${version} (Claude Code)` }
    case "doctor": return { text: `Claude Code doctor\n\nAuto-updates: ${updates ? "enabled" : "disabled (set by env: DISABLE_AUTOUPDATER)"}\nAuto-update channel: latest` }
    case "update": return replaceProgram()
    case "auth status --json": return { text: JSON.stringify({ loggedIn: signedIn, ...(signedIn && { email }) }), code: signedIn ? 0 : 1 }
    default: return await tools.claude(command) ?? { text: `unexpected: ${command}`, code: 64 }
  }
}

async function codex() {
  if (args[0] === "--no-daemon") return session("Codex", process.env.CODEX_HOME, codexServer())
  switch (command) {
    case "--version": return { text: `codex-cli ${version}` }
    case "login status": return { code: signedIn ? 0 : 1 }
    case "app-server": return hasAppServer ? appServer() : { code: 2 }
    default: return tools.codex(command) ?? { text: `unexpected: ${command}`, code: 64 }
  }
}

async function appServer() {
  const send = message => process.stdout.write(`${JSON.stringify(message)}\n`)
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method, params } = JSON.parse(line)
    appendFileSync(`${stateFile}.calls`, `codex app-server ${method}\n`)
    if (ignores.includes(method)) continue
    if (tools.appServer({ id, method, params, send })) continue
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

/** Like the real update: takes the command away, and brings it back with the new version. Whoever ends it in between leaves nothing. */
async function replaceProgram() {
  const program = join(dirname(stateFile), "bin", process.platform === "win32" ? `${agent}.cmd` : agent)
  await rename(program, `${program}.old`)
  if (updates === "held") await released()
  else await new Promise(resolve => setTimeout(resolve, 3000))
  writeFileSync(stateFile, JSON.stringify({ ...state(), version: UPDATED, updates: false }))
  await rename(`${program}.old`, program)
  return { text: `Successfully updated from ${version} to version ${UPDATED}` }
}

/** An interactive session that says where it runs and answers simple lines. */
async function session(name, profile, server) {
  const tools = connectTools(server)
  tools.catch(error => appendFileSync(`${stateFile}.calls`, `${agent} tools failed: ${error.message}\n`))
  const terminal = `${process.stdout.isTTY ? process.env.TERM : "no terminal"}`
  process.stdout.write(`${name} ${version}\r\naccount ${email}\r\nprofile ${profile}\r\nfolder ${process.cwd()}\r\nterminal ${terminal}\r\n`)
  writeFileSync(`${stateFile}.session`, String(process.pid))
  // Reads single keys like a real agent. Node notices a new window size on Windows only in this mode.
  const lines = createInterface({ input: process.stdin, output: process.stdout, terminal: true, prompt: "> " })
  process.stdin.on("keypress", (_text, { name: key }) => {
    if (key === "escape") process.stdout.write("\r\nyou pressed Escape\r\n> ")
  })
  lines.prompt()
  const asked = setInterval(() => void answerTest(tools), 50)
  for await (const line of lines) {
    const [word, argument] = line.trim().split(" ")
    if (word === "exit") {
      clearInterval(asked)
      await (await tools).close()
      lines.close()
      process.stdin.destroy()
      return { code: Number(argument ?? 0) }
    }
    if (word === "restart") {
      // Like /tui of the real Claude Code: it lets go of its tools, and then starts itself again with the same arguments.
      clearInterval(asked)
      await (await tools).close()
      lines.close()
      return { code: spawnSync(process.execPath, process.argv.slice(1), { stdio: "inherit" }).status }
    }
    if (word === "columns") process.stdout.write(`columns ${argument} ${process.stdout.getWindowSize()[0]}\r\n`)
    else if (word === "env") process.stdout.write(`${argument}=${process.env[argument] ?? "unset"}\r\n`)
    else if (word === "flood") for (let index = 0; index < Number(argument); index += 1) process.stdout.write(`line ${index} ${"x".repeat(60)}\r\n`)
    else process.stdout.write(`you said ${line}\r\n`)
    lines.prompt()
  }
  return {}
}

/** The real program itself in the member's terminal, with a scripted model. */
async function realSession() {
  const { tools, ended } = await runInteractive(real, args)
  const asked = setInterval(() => void answerTest(tools), 50)
  const code = await ended
  clearInterval(asked)
  return { code }
}

/** Claude Code hands its whole environment to a tool server, and adds what the file says. */
function claudeServer() {
  const { command, args: serverArgs, env } = JSON.parse(readFileSync(args[1], "utf8")).mcpServers.workbench
  writeFileSync(`${stateFile}.settings`, readFileSync(args[3], "utf8"))
  return { command, args: serverArgs, env: { ...process.env, ...env } }
}

/** Codex passes a short list of its own, and the variables it is told to. */
function codexServer() {
  const settings = Object.fromEntries(args.filter(arg => arg.startsWith("mcp_servers.")).map(arg => {
    const end = arg.indexOf("=")
    return [arg.slice("mcp_servers.".length, end), arg.slice(end + 1)]
  }))
  writeFileSync(`${stateFile}.settings`, JSON.stringify(settings))
  const texts = value => [...value.matchAll(/'''(.*?)'''/g)].map(([, text]) => text)
  const names = ["PATH", "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "SystemRoot", "SystemDrive", "ComSpec", "PATHEXT", ...texts(settings["workbench.env_vars"])]
  return {
    command: texts(settings["workbench.command"])[0],
    args: texts(settings["workbench.args"]),
    env: Object.fromEntries(names.flatMap(variable => process.env[variable] === undefined ? [] : [[variable, process.env[variable]]])),
  }
}

/** What the link is going to read. After a restart the file comes back a moment later. */
async function secretOf({ WORKBENCH_SESSION, WORKBENCH_SESSION_FILE }) {
  while (WORKBENCH_SESSION_FILE && !existsSync(WORKBENCH_SESSION_FILE)) await new Promise(resolve => setTimeout(resolve, 20))
  return WORKBENCH_SESSION ?? readFileSync(WORKBENCH_SESSION_FILE, "utf8")
}

async function connectTools(server) {
  writeFileSync(`${stateFile}.server`, JSON.stringify({ args: server.args, secret: await secretOf(server.env) }))
  if (real) return runReal(agent, real, args)
  // Only a session needs the client. Loading it takes several times as long as every other answer.
  const [{ Client }, { StdioClientTransport }] = await Promise.all([import("@modelcontextprotocol/client"), import("@modelcontextprotocol/client/stdio")])
  const client = new Client({ name: `fake-${agent}`, version: "1" }, { versionNegotiation: { mode: agent === "claude" ? "auto" : "legacy" } })
  client.setNotificationHandler("notifications/tools/list_changed", () => appendFileSync(`${stateFile}.calls`, `${agent} tools changed\n`))
  await client.connect(new StdioClientTransport({ ...server, stderr: "ignore" }))
  return client
}

/** Plays the model: asks for exactly what a test wrote down, and writes the answer beside it. */
async function answerTest(tools) {
  const prefix = `${basename(stateFile)}.ask-`
  for (const file of (await readdir(dirname(stateFile))).filter(name => name.startsWith(prefix))) {
    const ask = join(dirname(stateFile), file)
    const taken = ask.replace(".ask-", ".taken-")
    if (taking.has(file)) continue
    taking.add(file)
    await rename(ask, taken)
    const { tool, input } = JSON.parse(await readFile(taken, "utf8"))
    const answer = await tools
      .then(client => tool === undefined ? client.listTools() : client.callTool({ name: tool, arguments: input }, { timeout: 60_000 }))
      .catch(error => ({ failed: error.message }))
    if (!interactive) process.stdout.write(`\r\n${tool ?? "tools"}${answer.isError ? " refused" : ""}\r\n> `)
    writeFileSync(`${taken}.new`, JSON.stringify(answer))
    await rename(`${taken}.new`, ask.replace(".ask-", ".answer-"))
    await rm(taken)
  }
}
