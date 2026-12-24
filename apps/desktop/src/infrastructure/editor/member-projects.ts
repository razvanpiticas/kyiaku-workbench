import { recordPage, type ProductDescriptor } from "@workbench/products"
import { z } from "zod"

import type { MemberProject, MemberProjects } from "../../application/editor/agent-tools.ts"
import type { SignedInSite } from "../views/realm-memberships.ts"
import { askAs } from "../views/site-session.ts"

const UNAUTHORIZED = 401
const TIMEOUT_MS = 15_000

const writeAccessSchema = z.object({ writeAccess: z.enum(["Writing", "ReadOnly"]) })
const projectSchema = z.object({
  name: z.string(),
  deletedAtUtc: z.string().nullable(),
  recordings: z.array(z.object({ id: z.uuid(), fileName: z.string(), fingerprint: z.string() })),
  film: z.object({
    recordings: z.array(z.object({ id: z.uuid(), spokenTrack: z.int().min(0), language: z.string(), tracks: z.array(z.unknown()) })),
    pieces: z.array(z.unknown()),
  }),
})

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
    const service = recordPage([product], this.#videos.projectPage(projectId))?.service
    if (typeof service !== "string") throw new Error("A project of the video editor has one address of its own")
    const answer = await this.#ask(service, signal, product.focus.missingStatus)
    if (!answer || answer.status === product.focus.missingStatus) return undefined
    const { name, deletedAtUtc, recordings, film } = projectSchema.parse(await answer.json())
    return deletedAtUtc === null ? { name, recordings, used: film.recordings.map(({ tracks, ...recording }) => ({ ...recording, hasSound: tracks.length > 0 })), isEmpty: film.pieces.length === 0 } : undefined
  }

  /** Nothing comes back while nobody is signed in. */
  async #ask(address: string, signal: AbortSignal, expected?: number): Promise<Response | undefined> {
    const { product, access } = this.#site
    const limit = AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)])
    const pass = await access.pass(limit)
    if (!pass) return undefined
    const answer = await askAs(pass, product, address, limit)
    if (answer.status === UNAUTHORIZED) access.refused(pass.accessToken)
    if (!answer.ok && answer.status !== expected) throw new Error(`${product.id} answered ${answer.status} about a video`)
    return answer
  }
}
