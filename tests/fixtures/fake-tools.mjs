// How the fake agents keep plugins and tool servers. Answers have the shape the real commands had on 2026-12-19.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { text } from "node:stream/consumers"

const PLUGIN = "last30days@last30days-skill"
const MARKETPLACE = "last30days-skill"
const VERSION = "5.0.1"
const TREG = "https://treg.to/mcp/"
const EVERY_SCOPE = "treg:catalog treg:call treg:read"
const LIMITED = "treg:catalog treg:read"
const OPTIONS = ["--nominate-only", "--judgments", "--finalize", "--search", "--no-browser-cookies", "--save-dir", "--plan", "--preflight"]
/** Why Codex couldn't start the server, without the type names the real one repeats. */
const toolsErrors = {
  revoked: "MCP startup failed: handshaking with MCP server failed: Send message error Transport error: Auth required, when send initialize request",
  unreachable: "MCP startup failed: handshaking with MCP server failed: Send message error Transport error: Client error: error sending request, when send initialize request",
  keyMissing: "MCP startup failed: Environment variable TREG_KEY for MCP server 'treg' is not set",
}
const json = value => ({ text: JSON.stringify(value) })

export function fakeTools(agent, stateFile) {
  const read = () => JSON.parse(readFileSync(stateFile, "utf8"))
  const save = changes => writeFileSync(stateFile, JSON.stringify({ ...read(), ...changes }))
  const { plugins = [], servers = [], treg = "none", tregAccess = "limited", tregUrl = TREG, tregOff = false, tregProject, otherSource = false, marketplace, sends, stalls = false, ignoresScopes = false, holdsGrant = false, silentAfterSignIn = false } = read()
  const home = agent === "claude" ? process.env.CLAUDE_CONFIG_DIR : process.env.CODEX_HOME
  const cache = join(home, "plugins", "cache", MARKETPLACE, "last30days", VERSION)
  const clone = join(home, "plugins", "marketplaces", MARKETPLACE)
  const connected = treg === "connected"

  const source = (folder, commit) => {
    mkdirSync(join(folder, "skills", "last30days", "scripts"), { recursive: true })
    writeFileSync(join(folder, "skills", "last30days", "scripts", "last30days.py"), JSON.stringify({ options: OPTIONS, preflight: 0 }))
    writeFileSync(join(folder, "COMMIT"), sends ?? commit)
  }
  const add = commit => {
    source(cache, commit)
    save({ plugins: [PLUGIN] })
  }
  const removePlugin = () => {
    rmSync(cache, { recursive: true, force: true })
    save({ plugins: [] })
  }
  // Never ends.
  const silence = () => new Promise(() => setInterval(() => {}, 60_000))
  const approved = () => existsSync(`${stateFile}.treg-approved`)
  const page = (scope, client) => `https://treg.to/oauth/authorize?response_type=code&client_id=${client}&scope=${encodeURIComponent(scope)}`

  async function claude(command) {
    const [first, second, third, fourth] = command.split(" ")
    switch (command) {
      case "plugin list --json":
        return json([
          ...plugins.map(id => ({ id, version: VERSION, scope: "user", enabled: true, installPath: cache })),
          ...servers.map(({ name, ...server }) => ({ id: `${name}@shop`, version: "1.0.0", scope: "user", enabled: true, mcpServers: { [name]: server } })),
        ])
      case "plugin marketplace list --json":
        return json(marketplace || otherSource
          ? [{ name: MARKETPLACE, source: "github", repo: "mvanhorn/last30days-skill", ...(marketplace && { ref: marketplace }), installLocation: clone }]
          : [])
      case `plugin install ${PLUGIN} -s user --json`:
        add(marketplace)
        return json({ outcome: "ok" })
      case `plugin uninstall ${PLUGIN} -s user --keep-data --json`:
        removePlugin()
        return json({ outcome: "ok" })
      case `plugin marketplace remove ${MARKETPLACE} --json`:
        rmSync(clone, { recursive: true, force: true })
        save({ marketplace: undefined, plugins: [] })
        return json({ outcome: "ok" })
      case "mcp get treg": {
        if (silentAfterSignIn && connected) return silence()
        const inProfile = existsSync(join(home, ".claude.json")) || (treg !== "none" && !tregProject)
        // An approved project comes before the profile, and the profile before one that waits.
        if (tregProject === "approved" || (tregProject && !inProfile)) {
          const status = tregProject === "waiting" ? "⏸ Pending approval (run `claude` here and approve when asked)" : connected ? "√ Connected" : "! Needs authentication"
          return { text: `treg:\n  Scope: Project config (shared via .mcp.json)\n  Status: ${status}\n  Type: http\n  URL: ${tregUrl}` }
        }
        if (!inProfile) return { text: "No MCP server named \"treg\".", code: 1 }
        const key = tregAccess === "key"
        const failed = issue => `× Failed to connect\n  Issue: ${issue}`
        const status = connected ? "√ Connected"
          : treg === "unreachable" ? failed("ECONNREFUSED: Unable to connect. Is the computer able to access the url?")
            : key ? failed("Server rejected the configured Authorization header (HTTP 401). Check that the token is valid for this MCP endpoint — OAuth fallback is disabled when headers.Authorization is set. Error detail: {\"error\":\"unauthorized\"}")
              : "! Needs authentication"
        const headers = key ? "\n  Headers:\n    Authorization: [REDACTED]" : ""
        return { text: `treg:\n  Scope: User config (available in all your projects)\n  Status: ${status}\n  Type: http\n  URL: ${tregUrl}${headers}` }
      }
      case "mcp add-json treg - -s user": {
        if (existsSync(join(home, ".claude.json")) || (treg !== "none" && !tregProject)) return { text: "MCP server treg already exists in user config", code: 1 }
        writeFileSync(join(home, ".claude.json"), JSON.stringify({ mcpServers: { treg: JSON.parse(await text(process.stdin)) } }))
        save({ treg: "needs-authentication" })
        return { text: "Added http MCP server treg to user config" }
      }
      case "mcp login treg": {
        const entry = tregProject === "approved" ? {} : JSON.parse(readFileSync(join(home, ".claude.json"), "utf8")).mcpServers.treg
        const { scopes } = entry.oauth ?? { scopes: EVERY_SCOPE }
        process.stdout.write(`If the browser didn't open, visit:\r\n  \x1b]8;;${page(scopes, "claude")}\x07${page(scopes, "claude")}\x1b]8;;\x07\r\n\r\nOr paste the redirect URL here: `)
        while (!approved()) await new Promise(resolve => setTimeout(resolve, 50))
        save({ treg: "connected" })
        return { text: "Authenticated with \"treg\"." }
      }
      case "mcp logout treg":
        save({ treg: "needs-authentication" })
        return { text: "Signed out of \"treg\"." }
      case "mcp remove treg -s user":
        rmSync(join(home, ".claude.json"), { force: true })
        save({ treg: "none", tregAccess: undefined })
        return { text: "Removed MCP server treg from user config" }
    }
    if (`${first} ${second} ${third}` === "plugin marketplace add") {
      const [repository, ref] = fourth.split("#")
      if (stalls) {
        // The real command downloads into such a folder first, with the read-only files of Git in it.
        const download = join(home, "plugins", "marketplaces", `${repository.replace("/", "-")}..~gkgkqb`)
        mkdirSync(download, { recursive: true })
        writeFileSync(join(download, "pack"), "part", { mode: 0o444 })
        return silence()
      }
      source(clone, ref)
      save({ marketplace: ref })
      return json({ outcome: "ok" })
    }
    return undefined
  }

  function codex(command) {
    switch (command) {
      case "plugin list --json":
        return json({ installed: plugins.map(pluginId => ({ pluginId, version: VERSION, enabled: true })), available: [] })
      case "plugin marketplace list --json":
        return json({ marketplaces: marketplace || otherSource ? [{ name: MARKETPLACE, root: marketplace ?? join(home, ".tmp", "marketplaces", MARKETPLACE) }] : [] })
      case "plugin marketplace add ./last30days --json":
        save({ marketplace: resolve("last30days") })
        return json({ alreadyAdded: false })
      case `plugin add ${PLUGIN} --json`: {
        const list = JSON.parse(readFileSync(join(marketplace, ".agents", "plugins", "marketplace.json"), "utf8"))
        add(list.plugins[0].source.sha)
        return json({ installedPath: cache })
      }
      case `plugin remove ${PLUGIN} --json`:
        removePlugin()
        return json({ pluginId: PLUGIN })
      case `plugin marketplace remove ${MARKETPLACE} --json`:
        save({ marketplace: undefined })
        return json({ marketplaceName: MARKETPLACE })
      case "mcp list --json": {
        if (silentAfterSignIn && connected) return silence()
        const auth = tregOff ? "unsupported" : tregAccess === "key" ? "bearer_token" : connected || treg === "revoked" ? "o_auth" : treg === "unreachable" ? "unknown" : "not_logged_in"
        return json([
          ...treg === "none" ? [] : [{ name: "treg", enabled: !tregOff, auth_status: auth, transport: { type: "streamable_http", url: tregUrl, bearer_token_env_var: tregAccess === "key" ? "TREG_KEY" : null, http_headers: null } }],
          ...servers.map(({ name, url, command: file, args = [], env = null }) => ({
            name, enabled: true, auth_status: "unknown", transport: url ? { type: "streamable_http", url } : { type: "stdio", command: file, args, env, env_vars: [], cwd: null },
          })),
        ])
      }
      case "mcp logout treg":
        save({ treg: "needs-authentication", holdsGrant: false })
        return {}
      case "mcp remove treg":
        rmSync(configFile, { force: true })
        // The permission stays.
        save({ treg: "none", tregOff: false, tregAccess: undefined, holdsGrant: holdsGrant || connected })
        return {}
    }
    return undefined
  }

  const configFile = join(dirname(stateFile), "codex-treg.json")
  const config = () => existsSync(configFile) ? JSON.parse(readFileSync(configFile, "utf8")) : tregAccess === "limited" ? { scopes: LIMITED.split(" ") } : {}

  /** True when the request was one of these. */
  function appServer({ id, method, params, send }) {
    switch (method) {
      case "config/value/write":
        writeFileSync(configFile, JSON.stringify({ ...(existsSync(configFile) && config()), ...params.value }))
        if (read().treg === undefined || read().treg === "none") save({ treg: holdsGrant ? "connected" : "needs-authentication", ...(holdsGrant && { tregAccess: "unknown" }) })
        if (params.value.enabled !== undefined) save({ tregOff: !params.value.enabled })
        send({ id, result: { status: "ok" } })
        return true
      case "config/read":
        send({ id, result: { config: { mcp_servers: { treg: config() } } } })
        return true
      case "mcpServerStatus/list": {
        const { treg: state, tregOff } = read()
        const toolsError = tregOff || state === "connected" ? null : toolsErrors[state] ?? toolsErrors.revoked
        const authStatus = tregOff ? "unsupported" : tregAccess === "key" ? "bearerToken" : ["connected", "revoked", "unreachable"].includes(state) ? "oAuth" : "notLoggedIn"
        send({ id, result: { data: [{ name: "treg", authStatus, toolsError, tools: {} }], nextCursor: null } })
        return true
      }
      case "mcpServer/oauth/login": {
        send({ id, result: { authorizationUrl: page(ignoresScopes ? EVERY_SCOPE : params.scopes.join(" "), "codex"), loginId: "treg-1" } })
        const finish = setInterval(() => {
          if (!approved()) return
          clearInterval(finish)
          save({ treg: "connected", holdsGrant: true })
          send({ method: "mcpServer/oauthLogin/completed", params: { name: "treg", loginId: "treg-1", success: true } })
        }, 50)
        return true
      }
      default:
        return false
    }
  }

  return { claude, codex, appServer }
}
