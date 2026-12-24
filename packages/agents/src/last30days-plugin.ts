import { mkdir, readdir, realpath, rm, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"

import { AGENT, TOOL_LABEL, type Agent } from "@workbench/contracts"
import { run, SetupFailure, unverified } from "@workbench/programs"
import { z } from "zod"

import { claudeFolder } from "./claude-code/probe.ts"
import { profileFolder } from "./codex/probe.ts"
import { findExecutable } from "./executable.ts"
import type { AgentCommand } from "./host.ts"
import { findSkill } from "./last30days-engine.ts"
import { change, readJson } from "./profile-tool.ts"

const REPOSITORY = "mvanhorn/last30days-skill"
export const REPOSITORY_URL = `https://github.com/${REPOSITORY}`
/** The release Workbench was checked with. The commit fixes its content, which a tag doesn't. */
export const RELEASE = { version: "5.0.1", commit: "38a6cfb52081aa77c3bf9264cc254bc959d3903a" } as const
const NAME = "last30days"
const MARKETPLACE = "last30days-skill"
const PLUGIN = `${NAME}@${MARKETPLACE}`
/** How Claude Code names the folder of an unfinished download, before a random end. */
const DOWNLOAD = `${REPOSITORY.replace("/", "-")}..~`

export interface InstalledPlugin {
  readonly version: string | undefined
  readonly enabled: boolean
  /** False for a copy an organization or a project put there. */
  readonly removable: boolean
  /** Folder of the skill, when its engine is there. */
  readonly skill: string | undefined
}

/** One agent's own way to keep the plugin in its profile. */
export interface PluginHome {
  find(signal: AbortSignal): Promise<InstalledPlugin | undefined>
  /** Adds the pinned release. Anything else the publisher may serve is removed again. */
  install(signal: AbortSignal): Promise<void>
  remove(signal: AbortSignal): Promise<void>
}

export function pluginHome(agent: Agent, command: AgentCommand): PluginHome {
  switch (agent) {
    case AGENT.claudeCode: return new ClaudePlugin(command)
    case AGENT.codex: return new CodexPlugin(command)
  }
}

const claudePlugins = z.array(z.object({
  id: z.string(), version: z.string(), scope: z.string(), enabled: z.boolean(),
  installPath: z.string().optional(), projectPath: z.string().optional(),
}))
const claudeMarketplaces = z.array(z.object({
  name: z.string(), repo: z.string().optional(), ref: z.string().optional(), installLocation: z.string().optional(),
}))

class ClaudePlugin implements PluginHome {
  readonly #command: AgentCommand

  constructor(command: AgentCommand) {
    this.#command = command
  }

  async find(signal: AbortSignal): Promise<InstalledPlugin | undefined> {
    // The list also names copies that only other projects use.
    const found = (await this.#installed(signal)).find(({ projectPath }) => projectPath === undefined)
    return found && {
      version: found.version,
      enabled: found.enabled,
      removable: found.scope === "user",
      skill: found.installPath === undefined ? undefined : await findSkill(found.installPath),
    }
  }

  async install(signal: AbortSignal): Promise<void> {
    if (!await this.#marketplace(signal)) await this.#addMarketplace(signal)
    const added = await this.#marketplace(signal)
    if (!added) throw conflict(AGENT.claudeCode)
    if (added.installLocation === undefined || !await holdsRelease(this.#command, added.installLocation, signal)) {
      await this.#removeMarketplace(signal)
      throw mismatch()
    }
    await change(this.#command, ["plugin", "install", PLUGIN, "-s", "user", "--json"], couldNot("add", AGENT.claudeCode), signal)
  }

  async remove(signal: AbortSignal): Promise<void> {
    await change(this.#command, ["plugin", "uninstall", PLUGIN, "-s", "user", "--keep-data", "--json"], couldNot("remove", AGENT.claudeCode), signal)
    // Removing a source also removes every copy that other projects installed from it.
    if ((await this.#installed(signal)).length === 0 && await this.#ours(signal)) await this.#removeMarketplace(signal)
  }

  async #installed(signal: AbortSignal) {
    const plugins = claudePlugins.safeParse(await readJson(this.#command, ["plugin", "list", "--json"], signal))
    if (!plugins.success) throw unreadable()
    return plugins.data.filter(({ id }) => id === PLUGIN)
  }

  /** The source with the pinned release. Another source with this name is the member's own choice and stays. */
  async #marketplace(signal: AbortSignal) {
    const marketplaces = claudeMarketplaces.safeParse(await readJson(this.#command, ["plugin", "marketplace", "list", "--json"], signal))
    if (!marketplaces.success) throw unreadable()
    const found = marketplaces.data.find(({ name }) => name === MARKETPLACE)
    if (found && (found.repo !== REPOSITORY || found.ref !== RELEASE.commit)) throw conflict(AGENT.claudeCode)
    return found
  }

  async #ours(signal: AbortSignal): Promise<boolean> {
    try {
      return await this.#marketplace(signal) !== undefined
    } catch (error) {
      if (error instanceof SourceConflict) return false
      throw error
    }
  }

  /** Claude Code downloads into a folder of its own and forgets it when it is stopped, so an ended download is cleared away here. */
  async #addMarketplace(signal: AbortSignal): Promise<void> {
    const before = await this.#downloads()
    try {
      await change(this.#command, ["plugin", "marketplace", "add", `${REPOSITORY}#${RELEASE.commit}`, "--json"], couldNot("add", AGENT.claudeCode), signal)
    } catch (error) {
      for (const download of await this.#downloads()) {
        // Another copy of Claude Code may be busy with the ones that were there before.
        if (!before.includes(download)) await rm(join(this.#marketplaces, download), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      }
      throw error
    }
  }

  async #downloads(): Promise<string[]> {
    try {
      return (await readdir(this.#marketplaces)).filter(name => name.startsWith(DOWNLOAD))
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return []
      throw error
    }
  }

  get #marketplaces(): string {
    return join(claudeFolder(this.#command.env), "plugins", "marketplaces")
  }

  async #removeMarketplace(signal: AbortSignal): Promise<void> {
    await change(this.#command, ["plugin", "marketplace", "remove", MARKETPLACE, "--json"], couldNot("remove", AGENT.claudeCode), signal)
  }
}

const codexPlugins = z.object({ installed: z.array(z.object({ pluginId: z.string(), version: z.string().nullish(), enabled: z.boolean() })) })
const codexMarketplaces = z.object({ marketplaces: z.array(z.object({ name: z.string(), root: z.string() })) })
const codexAdded = z.object({ installedPath: z.string() })

/**
 * The publisher's own list for Codex names no version, so Codex would install whatever is newest even when the list
 * itself is pinned. A small list in the profile names the same plugin with its commit, which Codex checks.
 */
class CodexPlugin implements PluginHome {
  readonly #command: AgentCommand
  readonly #list: string

  constructor(command: AgentCommand) {
    this.#command = command
    this.#list = join(profileFolder(command.env), "workbench", NAME)
  }

  async find(signal: AbortSignal): Promise<InstalledPlugin | undefined> {
    const plugins = codexPlugins.safeParse(await readJson(this.#command, ["plugin", "list", "--json"], signal))
    if (!plugins.success) throw unreadable()
    const found = plugins.data.installed.find(({ pluginId }) => pluginId === PLUGIN)
    if (!found) return undefined
    const version = found.version ?? undefined
    const folder = join(profileFolder(this.#command.env), "plugins", "cache", MARKETPLACE, NAME)
    return {
      version,
      enabled: found.enabled,
      removable: true,
      skill: version === undefined ? undefined : await findSkill(join(folder, version)),
    }
  }

  async install(signal: AbortSignal): Promise<void> {
    const listed = await this.#marketplace(signal)
    if (listed === "other") throw conflict(AGENT.codex)
    const manifest = join(this.#list, ".agents", "plugins", "marketplace.json")
    await mkdir(dirname(manifest), { recursive: true })
    await writeFile(manifest, `${JSON.stringify({
      name: MARKETPLACE,
      plugins: [{ name: NAME, source: { source: "url", url: `${REPOSITORY_URL}.git`, sha: RELEASE.commit } }],
    }, undefined, 2)}\n`)
    if (listed === "none") {
      // A relative path has no characters that the command shim of npm would misread.
      const folder = { ...this.#command, cwd: dirname(this.#list) }
      await change(folder, ["plugin", "marketplace", "add", `./${NAME}`, "--json"], couldNot("add", AGENT.codex), signal)
    }
    const { stdout } = await change(this.#command, ["plugin", "add", PLUGIN, "--json"], couldNot("add", AGENT.codex), signal)
    const { installedPath } = codexAdded.parse(JSON.parse(stdout))
    if (await holdsRelease(this.#command, installedPath, signal)) return
    await this.remove(signal)
    throw mismatch()
  }

  async remove(signal: AbortSignal): Promise<void> {
    await change(this.#command, ["plugin", "remove", PLUGIN, "--json"], couldNot("remove", AGENT.codex), signal)
    if (await this.#marketplace(signal) !== "ours") return
    await change(this.#command, ["plugin", "marketplace", "remove", MARKETPLACE, "--json"], couldNot("remove", AGENT.codex), signal)
    await rm(this.#list, { recursive: true, force: true })
  }

  async #marketplace(signal: AbortSignal): Promise<"none" | "ours" | "other"> {
    const marketplaces = codexMarketplaces.safeParse(await readJson(this.#command, ["plugin", "marketplace", "list", "--json"], signal))
    if (!marketplaces.success) throw unreadable()
    const found = marketplaces.data.marketplaces.find(({ name }) => name === MARKETPLACE)
    if (!found) return "none"
    return await samePath(found.root, this.#list) ? "ours" : "other"
  }
}

class SourceConflict extends SetupFailure {}

function conflict(agent: Agent): SourceConflict {
  const command = agent === AGENT.codex ? "codex" : "claude"
  return new SourceConflict(
    "unsupported", `${TOOL_LABEL[agent]} already takes last30days from another source. Run “${command} plugin marketplace remove ${MARKETPLACE}”, then retry.`, "retry",
  )
}

function couldNot(verb: "add" | "remove", agent: Agent): string {
  return `${TOOL_LABEL[agent]} couldn't ${verb} last30days. Check your connection, then retry.`
}

function mismatch(): SetupFailure {
  return unverified("GitHub sent another version than the one you reviewed. It was removed again.")
}

function unreadable(): SetupFailure {
  return new SetupFailure("invalid", "The agent's plugin list couldn't be read.", "retry")
}

async function holdsRelease({ env }: AgentCommand, folder: string, signal: AbortSignal): Promise<boolean> {
  const file = await findExecutable("git", env, [])
  if (file === undefined) return false
  const { code, stdout } = await run({ file, args: ["rev-parse", "HEAD"], env, cwd: folder }, signal)
  return code === 0 && stdout.trim() === RELEASE.commit
}

async function samePath(left: string, right: string): Promise<boolean> {
  try {
    return await realpath(left) === await realpath(right)
  } catch {
    // A folder that isn't there any more is not this one.
    return false
  }
}
