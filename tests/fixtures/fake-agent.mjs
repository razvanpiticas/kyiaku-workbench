// Stands in for the claude and codex commands. Its state file decides what it answers, and it records every call.
import { spawn, spawnSync } from "node:child_process"
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import { readdir, readFile, rename, rm } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import { createInterface } from "node:readline"

import { fakeTools } from "./fake-tools.mjs"
import { addressOf, runInteractive, runReal } from "./real-agent.mjs"

const [agent, stateFile, ...args] = process.argv.slice(2)
/** The version after an update. */
const UPDATED = "2.2.0"
/** Questions that a round already took. On Windows two renames of the same file can both succeed. */
const taking = new Set()
const state = () => JSON.parse(readFileSync(stateFile, "utf8"))
appendFileSync(`${stateFile}.calls`, `${agent} ${args.join(" ")}\n`)
const command = args.join(" ")
const { version, signedIn = false, email = "member@example.test", holds = false, background = false, updates = false, appServer: hasAppServer = true, ignores = [], real, interactive = false, takesRequests = false, work = "done" } = state()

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
  // One of several at work is let go by the name of its folder.
  while (!existsSync(`${stateFile}.released`) && !existsSync(`${stateFile}.released-${basename(process.cwd())}`)) await new Promise(resolve => setTimeout(resolve, 50))
}

function listed() {
  const { status, stdout } = spawnSync(real, args, { encoding: "utf8", windowsHide: true })
  return { text: stdout.trim(), code: status ?? 1 }
}

async function claude() {
  if (args[0] === "--mcp-config" && updates && JSON.parse(readFileSync(args[3], "utf8")).env?.DISABLE_AUTOUPDATER !== "1") setTimeout(replaceProgram, 500)
  if (args[0] === "--mcp-config" && args.includes("-p")) return claudeEnd(await unattended(claudeServers()))
  if (args[0] === "--mcp-config" && interactive) return realSession()
  if (args[0] === "--mcp-config") return session("Claude Code", process.env.CLAUDE_CONFIG_DIR, claudeServers())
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
  if (args[0] === "--no-daemon" && args.includes("exec")) return codexEnd(await unattended(codexServers()))
  if (args[0] === "--no-daemon") return session("Codex", process.env.CODEX_HOME, codexServers())
  if (args[0] === "-c" && command.endsWith(" mcp list --json")) return mixed() ? { text: "Error: url is not supported for stdio", code: 1 } : tools.codex("mcp list --json")
  switch (command) {
    case "--version": return { text: `codex-cli ${version}` }
    case "login status": return { code: signedIn ? 0 : 1 }
    case "app-server": return hasAppServer ? appServer() : { code: 2 }
    default: return tools.codex(command) ?? { text: `unexpected: ${command}`, code: 64 }
  }
}

/** Like the real Codex, which refuses a program on the command line for a server whose address stands in its file. */
function mixed() {
  const { servers = [] } = state()
  return servers.some(({ name, url, plugin }) => url && !plugin && command.includes(`mcp_servers.${name}.command=`))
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
async function session(name, profile, servers) {
  const tools = connectTools(servers)
  tools.catch(error => appendFileSync(`${stateFile}.calls`, `${agent} tools failed: ${error.message}\n`))
  const terminal = `${process.stdout.isTTY ? process.env.TERM : "no terminal"}`
  process.stdout.write(`${name} ${version}\r\naccount ${email}\r\nprofile ${profile}\r\nfolder ${process.cwd()}\r\nterminal ${terminal}\r\n`)
  writeFileSync(`${stateFile}.session`, String(process.pid))
  appendFileSync(`${stateFile}.sessions`, `${JSON.stringify({ pid: process.pid, folder: process.cwd(), args })}\n`)
  say("idle")
  // Reads single keys like a real agent. Node notices a new window size on Windows only in this mode.
  const lines = createInterface({ input: process.stdin, output: process.stdout, terminal: true, prompt: takesRequests ? "❯ " : "> " })
  process.stdin.on("keypress", (_text, { name: key }) => {
    if (key === "escape") process.stdout.write("\r\nyou pressed Escape\r\n> ")
    if (takesRequests) setImmediate(closeLine)
  })
  /** An empty line of Claude Code has a rule below it. The library here takes it away with whatever is typed. */
  const closeLine = () => { if (lines.line === "") process.stdout.write(`\x1b7\r\n${"─".repeat(20)}\x1b8`) }
  lines.prompt()
  if (takesRequests) closeLine()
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
    if (word === "work" || word === "ask") say(word === "work" ? "working" : "blocked:kind=permission")
    else if (word === "rest") say("done")
    else if (word === "crash") process.kill(process.pid, "SIGKILL")
    else if (word === "columns") process.stdout.write(`columns ${argument} ${process.stdout.getWindowSize()[0]}\r\n`)
    else if (word === "env") process.stdout.write(`${argument}=${process.env[argument] ?? "unset"}\r\n`)
    else if (word === "flood") for (let index = 0; index < Number(argument); index += 1) process.stdout.write(`line ${index} ${"x".repeat(60)}\r\n`)
    else {
      process.stdout.write(`you said ${line}\r\n`)
      if (takesRequests) say("working")
    }
    lines.prompt()
    if (takesRequests) closeLine()
  }
  return {}
}

/** One piece of work without anybody there: the prompt is its input. Says whether it was done. */
async function unattended(servers) {
  let prompt = ""
  for await (const text of process.stdin.setEncoding("utf8")) prompt += text
  appendFileSync(`${stateFile}.work`, `${JSON.stringify({ pid: process.pid, folder: process.cwd(), args, prompt })}\n`)
  if (work === "held") {
    const tools = connectTools(servers)
    const asked = setInterval(() => void answerTest(tools), 50)
    await released()
    clearInterval(asked)
    await (await tools).close()
  }
  return work !== "failed"
}

/** What the real Claude Code 2.1.355 prints at its end, in short. It calls a failure a success too. */
function claudeEnd(done) {
  return { text: JSON.stringify({ type: "result", subtype: "success", is_error: !done, result: done ? "Done." : "Not logged in · Please run /login" }), code: done ? 0 : 1 }
}

/** What the real Codex 0.179.0 says at its end. Its log goes to the same place. */
function codexEnd(done) {
  process.stderr.write("codex\nDone.\n2026-12-22T12:27:36.018421Z ERROR codex_core::tools::router: error=exec_command failed\n")
  if (!done) process.stderr.write("Error: Not logged in. Run `codex login` or set CODEX_API_KEY.\n")
  return done ? { text: "Done." } : { code: 1 }
}

/** Like both real agents, it tells its terminal what it does. */
function say(status) {
  process.stdout.write(`\x1b]7501;state=${status}:app=fake\x1b\\`)
}

/** The real program itself in the member's terminal, with a scripted model. */
async function realSession() {
  const { tools, ended } = await runInteractive(real, args, claudeServers())
  const asked = setInterval(() => void answerTest(tools), 50)
  const code = await ended
  clearInterval(asked)
  return { code }
}

/** The tool server behind a link: "workbench" or a product. The variable of its secret says which. */
function idOf(serverArgs) {
  return serverArgs.at(-1).toLowerCase().replace(/^workbench_session_?/, "") || "workbench"
}

/** Claude Code hands its whole environment to a tool server, and adds what the file says. */
function claudeServers() {
  writeFileSync(`${stateFile}.settings`, readFileSync(args[3], "utf8"))
  return Object.entries(JSON.parse(readFileSync(args[1], "utf8")).mcpServers).map(([name, { command, args: serverArgs, env }]) =>
    ({ id: idOf(serverArgs), name, command, args: serverArgs, env: { ...process.env, ...env } }))
}

/** Codex passes a short list of its own, and the variables it is told to. */
function codexServers() {
  const settings = Object.fromEntries(args.filter(arg => arg.startsWith("mcp_servers.")).map(arg => {
    const end = arg.indexOf("=")
    return [arg.slice("mcp_servers.".length, end), arg.slice(end + 1)]
  }))
  writeFileSync(`${stateFile}.settings`, JSON.stringify(settings))
  const texts = value => [...value.matchAll(/'''(.*?)'''/g)].map(([, text]) => text)
  return Object.keys(settings).flatMap(setting => setting.endsWith(".command") ? [setting.slice(0, -".command".length)] : []).map(name => {
    const serverArgs = texts(settings[`${name}.args`])
    const names = ["PATH", "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "SystemRoot", "SystemDrive", "ComSpec", "PATHEXT", ...texts(settings[`${name}.env_vars`])]
    return {
      id: idOf(serverArgs), name, command: texts(settings[`${name}.command`])[0], args: serverArgs,
      env: Object.fromEntries(names.flatMap(variable => process.env[variable] === undefined ? [] : [[variable, process.env[variable]]])),
    }
  })
}

/** What the link is going to read. After a restart the file comes back a moment later. */
async function secretOf({ args: serverArgs, env: { WORKBENCH_SESSION_FILE: file, ...env } }) {
  while (file && !existsSync(file)) await new Promise(resolve => setTimeout(resolve, 20))
  return file ? readFileSync(file, "utf8") : env[serverArgs.at(-1)]
}

/**
 * Connects every tool server. A test names a product's tool with the product in front, such as mentat_add_entry, and one
 * of Workbench's own by its name alone.
 */
async function connectTools(servers) {
  const secrets = Object.fromEntries(await Promise.all(servers.map(async server => [server.id, await secretOf(server)])))
  writeFileSync(`${stateFile}.server`, JSON.stringify({ servers: servers.map(({ id, name, command, args: serverArgs }) => ({ id, name, command, args: serverArgs, secret: secrets[id] })) }))
  if (real) return runReal(agent, real, args, servers)
  // Only a session needs the client. Loading it takes several times as long as every other answer.
  const [{ Client }, { StdioClientTransport }] = await Promise.all([import("@modelcontextprotocol/client"), import("@modelcontextprotocol/client/stdio")])
  const clients = new Map(await Promise.all(servers.map(async ({ id, command, args: serverArgs, env }) => {
    const changed = () => appendFileSync(`${stateFile}.calls`, `${agent} ${id} tools changed\n`)
    const client = new Client({ name: `fake-${agent}`, version: "1" }, {
      versionNegotiation: { mode: agent === "claude" ? "auto" : "legacy" }, listChanged: { tools: { autoRefresh: false, onChanged: changed } },
    })
    await client.connect(new StdioClientTransport({ command, args: serverArgs, env, stderr: "ignore" }))
    return [id, client]
  })))
  return {
    callTool: ({ name, arguments: input }, options) => {
      const { server, tool } = addressOf(name, servers)
      return clients.get(server.id).request({ method: "tools/call", params: { name: tool, arguments: input } }, options)
    },
    listTools: async () => ({
      tools: (await Promise.all([...clients].map(async ([id, client]) => (await client.listTools()).tools.map(tool => ({ ...tool, name: id === "workbench" ? tool.name : `${id}_${tool.name}` }))))).flat(),
    }),
    close: () => Promise.all([...clients.values()].map(client => client.close())),
  }
}

/** Plays the model: asks for exactly what a test wrote down, and writes the answer beside it. */
async function answerTest(tools) {
  const prefix = `${basename(stateFile)}.ask-`
  for (const file of (await readdir(dirname(stateFile))).filter(name => name.startsWith(prefix))) {
    const ask = join(dirname(stateFile), file)
    const taken = ask.replace(".ask-", ".taken-")
    if (taking.has(file)) continue
    // Several sessions of one agent can run, each in a folder of its own. The session the question is for may take it
    // between the listing and the reading: then it is gone, and it was never this one's.
    const text = await readFile(ask, "utf8").catch(error => { if (error.code === "ENOENT") return undefined; throw error })
    if (text === undefined) continue
    const { tool, input, folder } = JSON.parse(text)
    if (folder !== undefined && folder !== process.cwd()) continue
    // Another round may have read the same question meanwhile.
    if (taking.has(file)) continue
    taking.add(file)
    await rename(ask, taken)
    const client = await tools.catch(error => ({ listTools: () => Promise.reject(error), callTool: () => Promise.reject(error) }))
    const asked = Date.now()
    const reply = await (tool === undefined ? client.listTools() : client.callTool({ name: tool, arguments: input }, { timeout: 60_000 }))
      .catch(error => ({ failed: error.message }))
    const answer = { ...reply, asked, answered: Date.now() }
    if (!interactive) process.stdout.write(`\r\n${tool ?? "tools"}${answer.isError ? " refused" : ""}\r\n> `)
    writeFileSync(`${taken}.new`, JSON.stringify(answer))
    await rename(`${taken}.new`, ask.replace(".ask-", ".answer-"))
    await rm(taken)
  }
}
