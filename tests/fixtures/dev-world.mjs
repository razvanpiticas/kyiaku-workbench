// Runs in Workbench before its own code, only under `pnpm dev --fake`. It answers the product partitions' requests from
// the fake products of tests/fixtures, as the e2e tests do, so nothing reaches a live site. The released program has none
// of this: the dev runner loads this file from the command line.
import { readFileSync } from "node:fs"

import { app, session } from "electron"

const world = JSON.parse(process.env["WORKBENCH_DEV_WORLD"] ?? "null")

/** A fake page can't set a cookie, so the sign-in of the fake site is put where a real one keeps it. */
function connect(name, address, landing) {
  const { protocol, cookies } = session.fromPartition(name)
  const keep = async (url, answer) => {
    const value = answer.headers.get("x-signed-in")
    const [known] = await cookies.get({ url, name: "session" })
    if (value === null || value === (known?.value ?? "")) return
    if (value === "") await cookies.remove(new URL("/", url).href, "session")
    else await cookies.set({ url: new URL("/", url).href, name: "session", value, httpOnly: true, secure: true, path: "/", expirationDate: Date.now() / 1000 + 86_400 })
  }
  protocol.handle("https", async request => {
    const body = request.method === "GET" ? undefined : await request.text()
    const authorization = request.headers.get("authorization")
    const headers = { "x-address": request.url, ...(authorization !== null && { authorization }) }
    const answer = await fetch(address, { method: request.method, headers, redirect: "manual", signal: request.signal, ...(body !== undefined && { body }) })
    await keep(request.url, answer)
    return answer
  })
  return landing === undefined ? Promise.resolve() : fetch(address, { headers: { "x-address": landing, "x-prime": "1" } }).then(answer => keep(landing, answer))
}

/** The publishers' recorded answers. An address without one fails to connect. */
function servePublishers(file) {
  const routes = JSON.parse(readFileSync(file, "utf8"))
  session.fromPartition("publishers").protocol.handle("https", request => {
    const body = routes[request.url]
    return body === undefined ? Response.error() : new Response(Buffer.from(body, "base64"))
  })
}

if (world !== null) {
  void app.whenReady().then(async () => {
    servePublishers(world.publishers)
    await Promise.all([
      ...world.sites.map(({ partition, landing }) => connect(partition, world.server, landing)),
      ...world.tools.map(partition => connect(partition, world.server)),
    ])
  })
}
