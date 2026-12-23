import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { readFile, rm, writeFile } from "node:fs/promises"
import { homedir, tmpdir, userInfo } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"

import type { TestInfo } from "@playwright/test"

const run = promisify(execFile)
/** Workbench and the test ask GitHub three times about one Codex release. A second try and others at the same address ask too. */
const NEEDED = 10
/** Holds why this computer has no Codex, for the stages after its installation. */
const LEFT_OUT = join("artifacts", "codex-left-out")

/**
 * Why GitHub's API won't answer this computer now, or undefined when it will. It gives every address 60 questions an
 * hour without an account, and GitHub's own runners share theirs. This question isn't counted.
 */
async function refusal(): Promise<string | undefined> {
  const answer = await fetch("https://api.github.com/rate_limit")
  if (!answer.ok) return `api.github.com answered ${answer.status} to the question how much it still allows this address`
  const { resources: { core } } = await answer.json() as { resources: { core: { limit: number, remaining: number, reset: number } } }
  if (core.remaining >= NEEDED) return undefined
  return `api.github.com allows this address ${core.remaining} more of ${core.limit} questions until ${new Date(core.reset * 1000).toISOString()}`
}

/** Decides whether Codex can be installed here. Says and keeps the reason if it can't. */
export async function whyNoCodex(info: TestInfo): Promise<string | undefined> {
  await rm(LEFT_OUT, { force: true })
  const cause = await refusal()
  if (cause === undefined) return undefined
  const reason = `Codex wasn't installed, because ${cause}. Its checksums come from there.`
  await writeFile(LEFT_OUT, reason)
  sayUnproven(info, reason)
  return reason
}

/** False when the installation left Codex out, and says so. A Codex that is missing for any other reason is a failure. */
export async function hasCodex(info: TestInfo): Promise<boolean> {
  if (!existsSync(LEFT_OUT)) return true
  sayUnproven(info, `${await readFile(LEFT_OUT, "utf8")} Only Claude Code was tested here.`)
  return false
}

/** Playwright's list names no reason. GitHub shows such a line on the page of the run too. */
function sayUnproven({ title }: TestInfo, reason: string): void {
  console.log(`::warning title=Not proven in this run::${title}: ${reason}`)
}

/** Gives every try of a test the member's home that its first try found, without what a failed one installed there. */
export async function sameHomeForEveryTry({ retry }: TestInfo): Promise<void> {
  // It empties a home, which may only be the container's.
  if (!existsSync("/.dockerenv")) throw new Error("Run this in the container of tests/native/linux/Dockerfile")
  const home = homedir()
  // Tests run one after another, some of them as root, so each account has one place.
  const kept = join(tmpdir(), `home-of-${userInfo().username}`)
  if (retry === 0) {
    await rm(kept, { recursive: true, force: true })
    await run("cp", ["-a", home, kept])
    return
  }
  // The failed try may have left a folder that nobody can write to.
  await run("chmod", ["-R", "u+rwX", home])
  await run("find", [home, "-mindepth", "1", "-delete"])
  await run("cp", ["-a", `${kept}/.`, home])
}
