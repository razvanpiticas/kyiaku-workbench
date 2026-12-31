import { scenePathSchema } from "@workbench/contracts"
import { recordPage, type ProductDescriptor } from "@workbench/products"
import { session } from "electron"
import { z } from "zod"

import type { MemberProject, MemberProjects } from "../../application/editor/agent-tools.ts"
import type { ProductChange } from "../access/runner-line.ts"
import type { SignedInSite } from "../views/realm-memberships.ts"
import { askAs, partitionOf } from "../views/site-session.ts"

const UNAUTHORIZED = 401
const TIMEOUT_MS = 15_000

/** What the founder recorded, in a product that names no other recordings yet too. */
const OWN_RECORDING = "Own"

const writeAccessSchema = z.object({ writeAccess: z.enum(["Writing", "ReadOnly"]) })
const projectSchema = z.object({
  name: z.string(),
  deletedAtUtc: z.string().nullable(),
  files: z.array(z.object({
    id: z.uuid(), fileName: z.string(), fingerprint: z.string(), lengthMs: z.number().nullable(),
    kind: z.enum(["Camera", "Picture", "Clip", "Sound", "Font", "Model", "Library", "Data"]),
  })).default([]),
  recordings: z.array(z.object({ id: z.uuid(), fileName: z.string(), fingerprint: z.string(), role: z.string().default(OWN_RECORDING) })),
  film: z.object({
    folder: z.record(scenePathSchema, z.union([
      z.object({ code: z.hash("sha256") }), z.object({ fileId: z.uuid(), isVoice: z.boolean().optional() }),
    ])).default({}),
    recordings: z.array(z.object({ id: z.uuid(), role: z.string().default(OWN_RECORDING), spokenTrack: z.int().min(0), language: z.string(), tracks: z.array(z.unknown()) })),
    pieces: z.array(z.unknown()),
  }),
})

/** The address at which the product's own services have a project. */
export function projectService(product: ProductDescriptor, projectId: string): string {
  const service = product.videos && recordPage([product], product.videos.projectPage(projectId))?.service
  if (typeof service !== "string") throw new Error("A project of the video editor has one address of its own")
  return service
}

export type FolderChange = { readonly method: "PUT", readonly text: string } | { readonly method: "POST", readonly body: unknown }
type AgentChange = FolderChange & { readonly runId: string }

/** A folder write names this particular run. Neither a redirect nor another product may receive its files. */
function changeFolder(product: ProductDescriptor, address: string, token: string, signal: AbortSignal, change: AgentChange): Promise<Response> {
  const { method, runId } = change
  return session.fromPartition(partitionOf(product.id)).fetch(address, {
    method, signal, credentials: "omit", cache: "no-store", redirect: "error",
    headers: {
      authorization: "Bearer " + token, "X-Benevox-Run-Id": runId,
      "content-type": method === "PUT" ? "text/plain; charset=utf-8" : "application/json",
    },
    body: method === "PUT" ? change.text : JSON.stringify(change.body),
  })
}

/** Asks one question as the member who is signed in to the product's site, or changes one thing there. Nothing comes back while nobody is signed in. */
export async function askAsMember({ product, access }: SignedInSite, address: string, signal: AbortSignal, change?: ProductChange | AgentChange, account?: string): Promise<Response | undefined> {
  const limit = AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)])
  const pass = await access.pass(limit)
  if (!pass || (account !== undefined && pass.account.id !== account)) return undefined
  const answer = change && "runId" in change
    ? await changeFolder(product, address, pass.accessToken, limit, change)
    : await askAs(pass, product, address, limit, change)
  if (answer.status === UNAUTHORIZED) access.refused(pass.accessToken)
  return answer
}

/** Asks the product that edits videos about the member's plan and projects, as the member who is signed in to its site. */
export class ProductProjects implements MemberProjects {
  readonly #site: SignedInSite
  readonly #videos: NonNullable<ProductDescriptor["videos"]>

  constructor(site: SignedInSite) {
    if (!site.product.videos) throw new Error(`${site.product.id} edits no videos`)
    this.#site = site
    this.#videos = site.product.videos
  }

  async mayWrite(signal: AbortSignal): Promise<boolean | undefined> {
    const answer = await this.#ask(this.#videos.writeAccess, signal)
    return answer && writeAccessSchema.parse(await answer.json()).writeAccess === "Writing"
  }

  async read(projectId: string, signal: AbortSignal): Promise<MemberProject | undefined> {
    const { product } = this.#site
    const answer = await this.#ask(projectService(product, projectId), signal, product.focus.missingStatus)
    if (!answer || answer.status === product.focus.missingStatus) return undefined
    const { name, deletedAtUtc, recordings, files, film } = projectSchema.parse(await answer.json())
    return deletedAtUtc === null ? {
      name, files, folder: film.folder,
      recordings: recordings.map(({ role, ...recording }) => ({ ...recording, isOfLook: role !== OWN_RECORDING })),
      used: film.recordings.map(({ tracks, role, ...recording }) => ({ ...recording, hasSound: tracks.length > 0, isClock: role === "Clock" })),
      isEmpty: film.pieces.length === 0,
    } : undefined
  }

  /** Nothing comes back while nobody is signed in. */
  async #ask(address: string, signal: AbortSignal, expected?: number): Promise<Response | undefined> {
    const answer = await askAsMember(this.#site, address, signal)
    if (answer && !answer.ok && answer.status !== expected) throw new Error(`${this.#site.product.id} answered ${answer.status} about a video`)
    return answer
  }
}
