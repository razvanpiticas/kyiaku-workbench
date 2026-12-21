import { spawn } from "node:child_process"
import { readFile } from "node:fs/promises"
import { join } from "node:path"

/**
 * `pnpm test:e2e:dev [spec] [playwright options]`: runs e2e specs against the program that a running `pnpm dev` keeps
 * built, with its page from the same dev server, so no full build comes first.
 */
const own = join(import.meta.dirname, "..", ".dev", "dev.json")
const running = await readFile(own, "utf8").then(text => JSON.parse(text) as { server: string }, () => undefined)
if (running === undefined) {
  console.error("Start `pnpm dev` first: it builds the program these specs run.")
  process.exit(1)
}
const answer = await fetch(running.server).catch(() => undefined)
if (!answer?.ok) {
  console.error(`The dev server at ${running.server} doesn't answer. Start \`pnpm dev\` again.`)
  process.exit(1)
}
/** Runs the specs of one project, and passes when none of them belongs to it. */
const run = (project: string) => new Promise<number>(resolve => {
  spawn("pnpm", ["exec", "playwright", "test", `--project=${project}`, "--pass-with-no-tests", ...process.argv.slice(2)], {
    stdio: "inherit",
    shell: process.platform === "win32",
    env: { ...process.env, WORKBENCH_DEV_SERVER: running.server },
  }).on("exit", code => resolve(code ?? 1))
})
// The specs that need the desktop to themselves run after the others, never beside them.
const together = await run("e2e")
const alone = await run("e2e-alone")
process.exit(together || alone)
