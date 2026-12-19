// Stands in for treg.to: its public metadata, an authorization that always agrees, and three tools. Records every request.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs"
import { createServer } from "node:https"
import { join } from "node:path"
import { text } from "node:stream/consumers"

const ORIGIN = "https://treg.to"
const SCOPES = ["treg:catalog", "treg:call", "treg:read"]
const METADATA = `${ORIGIN}/.well-known/oauth-protected-resource`
const TOOLS = ["balance", "catalog_search", "call"].map(name => ({ name, description: name, inputSchema: { type: "object", properties: {} } }))
const folder = process.argv[2]
const requests = join(folder, "requests")
const codes = new Map()
const tokens = new Set()
let issued = 0
writeFileSync(requests, "", { mode: 0o644 })

createServer({ key: readFileSync(join(folder, "key.pem")), cert: readFileSync(join(folder, "cert.pem")) }, async (request, response) => {
  const url = new URL(request.url, ORIGIN)
  const body = await text(request)
  const json = (status, value, headers = {}) => {
    response.writeHead(status, { "content-type": "application/json", ...headers })
    response.end(JSON.stringify(value))
  }
  const message = url.pathname === "/mcp/" && body ? JSON.parse(body) : undefined
  appendFileSync(requests, `${request.method} ${url.pathname} ${message?.method ?? url.searchParams.get("scope") ?? ""}\n`)

  if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) {
    return json(200, { resource: `${ORIGIN}/mcp/`, authorization_servers: [ORIGIN], scopes_supported: SCOPES, bearer_methods_supported: ["header"] })
  }
  if (url.pathname === "/.well-known/oauth-authorization-server") {
    return json(200, {
      issuer: ORIGIN, scopes_supported: SCOPES, response_types_supported: ["code"], grant_types_supported: ["authorization_code"],
      ...Object.fromEntries(["authorization", "token", "registration", "revocation"].map(name => [`${name}_endpoint`, `${ORIGIN}/oauth/${name}`])),
      code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"], client_id_metadata_document_supported: true,
    })
  }
  if (url.pathname === "/oauth/authorization") {
    const code = `code-${issued += 1}`
    codes.set(code, url.searchParams.get("scope"))
    const back = new URL(url.searchParams.get("redirect_uri"))
    back.searchParams.set("code", code)
    back.searchParams.set("state", url.searchParams.get("state"))
    response.writeHead(302, { location: back.href })
    return response.end()
  }
  if (url.pathname === "/oauth/token") {
    const token = `token-${issued += 1}`
    tokens.add(token)
    return json(200, { access_token: token, token_type: "Bearer", expires_in: 3600, scope: codes.get(new URLSearchParams(body).get("code")) })
  }
  if (url.pathname === "/oauth/revocation") {
    tokens.delete(new URLSearchParams(body).get("token"))
    return json(200, {})
  }
  // Not part of Treg. The test uses it to take the newest permission back.
  if (url.pathname === "/test/revoke") {
    tokens.delete([...tokens].at(-1))
    return json(200, {})
  }
  if (url.pathname !== "/mcp/") return json(404, {})
  if (!tokens.has(request.headers.authorization?.slice("Bearer ".length))) {
    return json(401, { error: "unauthorized" }, { "www-authenticate": `Bearer scope="${SCOPES.join(" ")}", resource_metadata="${METADATA}"` })
  }
  if (!message) return json(405, {})
  if (message.id === undefined) return json(202, {})
  const reply = {
    initialize: { protocolVersion: message.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "treg", version: "1" } },
    "tools/list": { tools: TOOLS },
  }[message.method]
  return json(200, { jsonrpc: "2.0", id: message.id, ...(reply ? { result: reply } : { error: { code: -32601, message: "Not here" } }) })
}).listen(443, "127.0.0.1")
