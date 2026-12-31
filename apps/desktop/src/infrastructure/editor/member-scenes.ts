import { MOST_CODE_BYTES, scenePathSchema } from "@workbench/contracts"
import { z } from "zod"

import { FolderRefusal, type SceneText } from "../../application/editor/scene-files.ts"
import type { FolderRun, FolderService, SavedSceneFile, ScenePut, VoiceProgress } from "../../application/editor/scene-folder.ts"
import type { SignedInSite } from "../views/realm-memberships.ts"
import { askAsMember, projectService, type FolderChange } from "./member-projects.ts"
import type { CodeSource } from "./scene-code-store.ts"

const missingSchema = z.array(z.hash("sha256"))
const problem = z.object({ errors: z.record(z.string(), z.array(z.string())).optional(), detail: z.string().optional() })
const saved = z.object({ filmVersion: z.int().nonnegative(), files: z.array(z.object({ path: scenePathSchema, fileId: z.uuid() })) })
const live = z.object({ filmVersion: z.int().nonnegative(), transcripts: z.array(z.object({
  id: z.uuid(), fileId: z.uuid().nullish(), heardLanguage: z.string().nullable(), askedLanguage: z.string(), track: z.int().nonnegative(),
  isComplete: z.boolean(), partCount: z.int().nonnegative(),
})) })
const INVALID = 400
const NOT_FOUND = 404
const UNAUTHORIZED = 401
const FORBIDDEN = 403
const CONFLICT = 409
const TOO_LARGE = 413

/** Reads as the member and writes as the agent that started this work. A renewed pass must still belong to that same member. */
export class MemberScenes implements FolderService, CodeSource {
  readonly #site: SignedInSite
  readonly #member = new WeakMap<FolderRun, string>()
  readonly #version = new WeakMap<FolderRun, number>()

  constructor(site: SignedInSite) {
    this.#site = site
  }

  get account(): string | undefined {
    return this.#site.access.account?.id
  }

  async load(account: string, projectId: string, sha256: string, signal: AbortSignal): Promise<Uint8Array | undefined> {
    const address = projectService(this.#site.product, projectId) + "/code/" + sha256
    const response = await askAsMember(this.#site, address, signal, undefined, account)
    if (!response?.ok || this.account !== account) return undefined
    if (Number(response.headers.get("content-length")) > MOST_CODE_BYTES) throw new Error("Benevox answered with too much code")
    return new Uint8Array(await response.arrayBuffer())
  }

  async missing(run: FolderRun, sha256: readonly string[]): Promise<readonly string[]> {
    const account = this.account
    if (!account) throw new FolderRefusal("Sign in to Benevox again.")
    this.#member.set(run, account)
    const response = await this.#change(run, "code/missing", { method: "POST", body: { sha256 } })
    return missingSchema.parse(await response.json())
  }

  async send(run: FolderRun, { text, sha256 }: SceneText): Promise<void> {
    await this.#change(run, "code/" + sha256, { method: "PUT", text })
  }

  async put(run: FolderRun, put: readonly ScenePut[], gone: readonly string[]): Promise<readonly SavedSceneFile[]> {
    const response = await this.#change(run, "folder", { method: "POST", body: { put, gone } })
    const { filmVersion, files } = saved.parse(await response.json())
    this.#version.set(run, filmVersion)
    return files
  }

  async voices(run: FolderRun, signal: AbortSignal): Promise<readonly VoiceProgress[]> {
    const account = this.#member.get(run)
    if (!account || account !== this.account) throw new Error("The member changed while the page was writing down words")
    // The unchanged film can be much larger than the transcript status.
    const version = this.#version.get(run)
    const address = projectService(this.#site.product, run.projectId) + "/live" + (version === undefined ? "" : "?afterFilmVersion=" + version)
    const response = await askAsMember(this.#site, address, signal, undefined, account)
    if (!response?.ok) throw new Error("Benevox could not say how far the words are")
    const { filmVersion, transcripts } = live.parse(await response.json())
    this.#version.set(run, filmVersion)
    return transcripts.flatMap(({ id, fileId, askedLanguage, track, ...progress }) =>
      fileId && askedLanguage === "auto" && track === 0 ? [{ transcriptId: id, fileId, ...progress }] : [])
  }

  async #change(run: FolderRun, path: string, change: FolderChange): Promise<Response> {
    const { projectId, runId, signal } = run
    const account = this.#member.get(run)
    if (!account || account !== this.account) throw new FolderRefusal("Another account is signed in to Benevox now. Start your work again.")
    const address = projectService(this.#site.product, projectId) + "/" + path
    const response = await askAsMember(this.#site, address, signal, { ...change, runId }, account)
    if (response?.ok) return response
    if (!response || response.status === UNAUTHORIZED) throw new FolderRefusal("Sign in to Benevox again.")
    if (response.status === INVALID) {
      const read = problem.safeParse(await response.json().catch(() => undefined))
      const why = read.success && (Object.values(read.data.errors ?? {}).flat().find(Boolean) || read.data.detail)
      throw new FolderRefusal(why || "Check the paths in the project's folder and send the change again.")
    }
    if (response.status === NOT_FOUND && path === "code/missing") throw new FolderRefusal("Benevox doesn't know scenes yet.")
    if (response.status === NOT_FOUND) throw new FolderRefusal("This project isn't here any more.")
    if (response.status === CONFLICT || response.status === FORBIDDEN) throw new FolderRefusal("This work can no longer change the folder. Check the project and start your work again.")
    if (response.status === TOO_LARGE) throw new FolderRefusal("Benevox takes up to 16 MB of code for a scene. Name data and libraries in keepHere.")
    throw new Error("Benevox answered " + response.status + " about a project's folder")
  }
}
