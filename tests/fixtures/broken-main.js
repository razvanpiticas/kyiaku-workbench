// The program of releases that only fail once they really start. Their helpers still name their version.
import { app, protocol } from "electron"

const version = app.getVersion()
const helperAt = process.argv.indexOf("--helper")
const isDesktop = helperAt === -1
const isRunningHelper = !isDesktop && process.argv[helperAt + 1] === "run"

if (version === "0.5.0" && isDesktop) {
  const handle = protocol.handle.bind(protocol)
  protocol.handle = (scheme, answer) => handle(scheme, request => request.url.endsWith(".js")
    ? new Response("throw new Error('broken page')", { headers: { "content-type": "text/javascript" } })
    : answer(request))
}

if (version === "0.3.0" && isDesktop || version === "0.4.0" && isRunningHelper) app.exit(1)
else if (version === "0.6.0" && isRunningHelper) setInterval(() => {}, 1000)
else await import("./main.js")
