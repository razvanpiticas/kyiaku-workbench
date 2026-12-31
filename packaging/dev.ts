import { execFile, spawn, type ChildProcess } from "node:child_process"
import { mkdir, readdir, rm, stat, writeFile } from "node:fs/promises"
import { createServer as freePort, type AddressInfo, type Socket } from "node:net"
import { basename, join } from "node:path"
import { parseArgs } from "node:util"

import react from "@vitejs/plugin-react"
import { PERSON_TOOLS_FILE, VIDEO_TOOLS_FILE } from "@workbench/contracts"
import { LOCAL_BENEVOX } from "@workbench/products/benevox-local"
import electron from "electron"
import { build, createServer, type Rolldown } from "vite"

import { VIDEO_TOOLS_HOOK, VideoToolsHost } from "../tests/fixtures/video-tools-host.ts"
import { DEV_BENEVOX_VARIABLE, DEV_SERVER_VARIABLE, desktop, dist, EDITOR_PRELOAD, launcher, program, renderer, VIDEO_ENGINE } from "./bundles.ts"
import { currentChannel } from "./channel.ts"
import { readBuiltVideoTools, VIDEO_TOOLS_OUTPUT } from "./video-tools/built.ts"

/**
 * `pnpm dev [--fake] [--disable-gpu]`: the window's page comes from Vite's development server and changes as a file is saved, the main
 * process and the preload are built again on every change, and Electron starts again by itself after a main change.
 * `--fake` starts it with the fake products, agents and computer of tests/fixtures instead of the real ones. Without it, the
 * Benevox tab opens the local Benevox when one answers on this computer.
 * `--disable-gpu` exercises the editor on a computer that must draw on the processor.
 */
const { values: { fake, "disable-gpu": disableGpu } } = parseArgs({
  options: { fake: { type: "boolean", default: false }, "disable-gpu": { type: "boolean", default: false } },
})
const root = join(import.meta.dirname, "..")
/** Ignored by git, and the profile of a dev Workbench stays here, apart from the member's installed one. */
const own = join(root, ".dev")
const debugPort = Number(process.env["WORKBENCH_DEBUG_PORT"] ?? 9333)
const HOOK = join(import.meta.dirname, "dev-hook.mjs")
/** The first answer of a Next.js in development has to be compiled. Where nothing runs, the refusal comes at once. */
const LOCAL_WAIT_MS = 15_000
const log = (text: string) => console.log(`[dev] ${text}`)

await mkdir(own, { recursive: true })
if (await isStale(join(desktop, "src", "launcher"), join(dist, "launcher"))) {
  log("building the launcher of the console's tabs")
  await launcher()
}

const port = await unusedPort()
const page = await createServer({
  configFile: false,
  root: renderer,
  base: "/",
  plugins: [react()],
  define: { "process.env.WORKBENCH_CHANNEL": JSON.stringify(currentChannel.name) },
  // The page's own address is app://workbench, so it is told where to hear about changes.
  server: { host: "127.0.0.1", port, strictPort: true, hmr: { protocol: "ws", host: "127.0.0.1", port, clientPort: port } },
})
await page.listen()
const server = `http://127.0.0.1:${port}`
log(`page served from ${server}`)

const hasLocalBenevox = !fake && await answers(`${LOCAL_BENEVOX.site}/api/health`)
if (!fake) log(hasLocalBenevox ? `the Benevox tab opens ${LOCAL_BENEVOX.site}` : `no Benevox runs at ${LOCAL_BENEVOX.site}, so its tab opens the live one`)

// A package that was made here left its own list, which names a release that may not be there yet.
await rm(join(dist, "main", VIDEO_TOOLS_FILE), { force: true })
await rm(join(dist, "main", PERSON_TOOLS_FILE), { force: true })
const tools = await offerVideoTools()
const world = fake ? await (await import("../tests/fixtures/dev-world.ts")).startWorld(own) : undefined
const data = world?.computer.data ?? join(own, "profile")
await writeFile(join(own, "dev.json"), JSON.stringify({ server, debug: `http://127.0.0.1:${debugPort}`, data, fake }, null, 2))

/** One run of Electron, and the connection its dev hook opens back to this runner. */
interface Copy {
  readonly child: ChildProcess
  control?: Socket
  stopping?: Promise<void>
}
const copies = new Map<number, Copy>()
let app: Copy | undefined
const orders = freePort(socket => {
  socket.setEncoding("utf8")
  socket.on("error", () => undefined)
  let copy: Copy | undefined
  socket.on("data", (text: string) => {
    for (const line of text.split("\n")) {
      const hello = /^hello (\d+)/.exec(line)
      if (hello) {
        copy = copies.get(Number(hello[1]))
        if (copy) copy.control = socket
        // It was told to leave before it could hear it.
        if (copy?.stopping) socket.write("quit\n")
      }
      // Workbench has ended its work and written the sites' storage. What is left is Chromium's own ending.
      // Its own processes notice that it is gone and end by themselves.
      if (line === "released" && copy) copy.child.kill()
    }
  })
})
await new Promise<void>(resolve => orders.listen(0, "127.0.0.1", resolve))
let leaving = false
/** When the change that restarts or reloads was seen, to say how long it took. */
let changed = 0

function start(): void {
  const started = performance.now()
  const env = {
    ...world ? world.computer.env : process.env,
    [DEV_SERVER_VARIABLE]: server,
    ...hasLocalBenevox && { [DEV_BENEVOX_VARIABLE]: "local" },
    WORKBENCH_DEV_CONTROL: String((orders.address() as AddressInfo).port),
    ...tools && { ...tools.env, WORKBENCH_DEV_VIDEO_TOOLS_HOOK: VIDEO_TOOLS_HOOK },
    ...world && {
      WORKBENCH_DEV_WORLD: JSON.stringify(world.link),
      WORKBENCH_DEV_WORLD_HOOK: join(root, "tests", "fixtures", "dev-world.mjs"),
    },
  }
  const args = ["-r", HOOK, desktop, `--user-data-dir=${data}`, `--remote-debugging-port=${debugPort}`, ...world ? ["--proxy-server=http://127.0.0.1:9"] : []]
  if (disableGpu) args.push("--disable-gpu")
  const child = spawn(electron as unknown as string, args, { env, stdio: ["ignore", "pipe", "inherit"] })
  const copy: Copy = { child }
  if (child.pid !== undefined) copies.set(child.pid, copy)
  app = copy
  child.stdout?.setEncoding("utf8")
  child.stdout?.on("data", (text: string) => {
    process.stdout.write(text)
    if (text.includes("[dev] page loaded") && changed !== 0) {
      log(`restarted: ${Math.round(performance.now() - changed)} ms from the change, ${Math.round(performance.now() - started)} ms from the new start`)
      changed = 0
    }
  })
  child.on("exit", () => {
    if (child.pid !== undefined) copies.delete(child.pid)
    if (app === copy) app = undefined
    // The member closed the window, so the whole loop ends.
    if (copy.stopping === undefined && !leaving) void leave(0)
  })
}

/** Tells a copy to leave, once. A copy that hangs on its way out is ended, so the loop never waits long for it. */
function stop(copy: Copy | undefined): Promise<void> {
  if (!copy || copy.child.exitCode !== null) return Promise.resolve()
  if (copy.stopping) return copy.stopping
  const asked = performance.now()
  copy.stopping = new Promise<void>(resolve => {
    copy.child.once("exit", () => {
      log(`the old copy left in ${Math.round(performance.now() - asked)} ms`)
      clearTimeout(late)
      resolve()
    })
    const late = setTimeout(() => end(copy.child), 5_000)
  })
  copy.control?.write("quit\n")
  return copy.stopping
}

/** One restart at a time: changes saved while one runs restart once more afterwards. */
let cycle = Promise.resolve()
function restart(): void {
  cycle = cycle.then(async () => {
    await stop(app)
    start()
  })
}

/** Builds an entry again on every change of its sources. `changing` and `built` are called for every build but the first. */
async function watch(entry: string, folder: string, format: "es" | "cjs", changing: () => void, built: () => void): Promise<undefined> {
  const config = program(entry, folder, format, "dev")
  // The old copy may still load a chunk while the new build is written, so nothing is emptied first.
  const watcher = await build({ ...config, build: { ...config.build, emptyOutDir: false, watch: {} } }) as Rolldown.RolldownWatcher
  const { promise, resolve } = Promise.withResolvers<undefined>()
  let first = true
  let began = 0
  watcher.on("event", event => {
    if (event.code === "BUNDLE_START" && !first) {
      began = performance.now()
      changed ||= began
      log(`${entry} changed, building`)
      changing()
    }
    if (event.code === "ERROR") console.error(`[dev] ${entry} failed to build`, event.error)
    if (event.code === "BUNDLE_END") void event.result.close()
    if (event.code !== "END") return
    if (first) resolve(undefined)
    else {
      log(`${entry} built in ${Math.round(performance.now() - began)} ms`)
      built()
    }
    first = false
  })
  return promise
}

await Promise.all([
  // The old copy starts to leave as soon as a change is seen, while the new one builds.
  watch("main.ts", "main", "es", () => void stop(app), restart),
  watch(VIDEO_ENGINE.entry, VIDEO_ENGINE.folder, "es", () => void stop(app), restart),
  watch("preload/index.ts", "preload", "cjs", () => undefined, () => {
    log("reloading the window")
    app?.control?.write("reload\n")
  }),
  watch(EDITOR_PRELOAD.entry, EDITOR_PRELOAD.folder, "cjs", () => undefined, () => {
    log("reloading the sites")
    app?.control?.write("reload-sites\n")
  }),
])
start()
log(`Workbench${fake ? " in the fake world" : ""} started. Attach with: pnpm exec playwright-cli attach --cdp=http://127.0.0.1:${debugPort}`)

async function leave(code: number): Promise<void> {
  if (leaving) return
  leaving = true
  app?.control?.end()
  orders.close()
  await page.close()
  await world?.stop()
  await tools?.stop()
  process.exit(code)
}
process.on("SIGINT", () => void leave(0))
process.on("SIGTERM", () => void leave(0))

/** Ends a copy of Electron with every process it started, which only this runner started. */
function end(copy: ChildProcess | undefined): void {
  if (!copy?.pid || copy.exitCode !== null) return
  if (process.platform === "win32") execFile("taskkill", ["/PID", String(copy.pid), "/T", "/F"], () => undefined)
  else copy.kill("SIGKILL")
}

/** Offers the video tools that `pnpm video-tools` made here. Without them this Workbench offers none. */
async function offerVideoTools(): Promise<VideoToolsHost | undefined> {
  const { platform, arch } = process
  const built = (platform === "win32" || platform === "linux") && (arch === "x64" || arch === "arm64") ? await readBuiltVideoTools(platform, arch) : undefined
  if (built) return (await VideoToolsHost.start(join(VIDEO_TOOLS_OUTPUT, basename(built.url)), built)).offerPeople()
  log("no video tools were made here, so none are offered. `pnpm video-tools` makes them")
  return undefined
}

/** True when something at this address says that it works. */
function answers(address: string): Promise<boolean> {
  return fetch(address, { signal: AbortSignal.timeout(LOCAL_WAIT_MS) }).then(({ ok }) => ok, () => false)
}

/** A free port of this computer, so two checkouts can each run one. */
function unusedPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = freePort().listen(0, "127.0.0.1", () => {
      const { port: free } = probe.address() as AddressInfo
      probe.close(() => resolve(free))
    }).on("error", reject)
  })
}

/** True when a built folder is missing or older than one of its sources. */
async function isStale(source: string, made: string): Promise<boolean> {
  const builtAt = await stat(made).then(found => found.mtimeMs, () => 0)
  const files = await readdir(source, { recursive: true, withFileTypes: true })
  for (const file of files.filter(entry => entry.isFile())) {
    if ((await stat(join(file.parentPath, file.name))).mtimeMs > builtAt) return true
  }
  return false
}
