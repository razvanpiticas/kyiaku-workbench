import {
  EDITOR_CHANNEL, EDITOR_LINK_VERSION, EDITOR_QUESTIONS, LINK_LIMIT, fileUseSchema, linkEventSchema, questionSchema,
  type Ability, type Answer, type DroppedFile, type FileUse, type Hello, type LinkEvent, type LinkInput, type QuestionName, type LinkValue, type PageTools, type PortNote, type VideoExport,
} from "@workbench/contracts"
import type { IpcMainInvokeEvent, MessagePortMain, WebContents } from "electron"
import { z } from "zod"

/** How long a page waits for the product's answer about its member. */
const MEMBER_WAIT_MS = 15_000

/** Before page.knows, another kind or a stopped state would invalidate the whole list for a released page. */
function releasedList(videos: readonly VideoExport[]): VideoExport[] {
  return videos.filter(video => (!video.kind || video.kind === "Mp4") && video.size !== "Hd720" && video.size !== "Uhd8k")
    .map(video => video.status === "Stopped" ? { ...video, status: "Cancelled" } : video)
}

const droppedSchema: z.ZodType<readonly DroppedFile[]> = z.array(z.object({ name: z.string().min(1), path: z.string() })).min(1)
/** Nothing from a page that knows of recordings only. */
const dropUseSchema = z.union([fileUseSchema, z.literal("Anything")]).optional()

/** Who sent a question, as Chromium says it. */
export interface Asker {
  readonly isMainFrame: boolean
  readonly origin: string
  /** Something was just pressed on the page. */
  readonly isPressed: boolean
  /** The view that shows the page. Nothing is read from it: it only tells one page from another. */
  readonly view: object
}

type QuestionsOf<Kind extends Ability> = { [Name in QuestionName]: (typeof EDITOR_QUESTIONS)[Name]["ability"] extends Kind ? Name : never }[QuestionName]
type Run<Name extends QuestionName> = (input: LinkInput<Name>, asker: Asker) => Promise<Answer<LinkValue<Name>>>
/** One ability: it answers every question that belongs to it. */
export type AbilityAnswers<Kind extends Ability> = { readonly [Name in QuestionsOf<Kind>]: Run<Name> }
/** What can come with the pages of the product, beside their questions. */
type TakeDropped = (files: readonly DroppedFile[]) => Promise<Answer<LinkValue<"recordings.pick">>>
type TakeDroppedFor = (files: readonly DroppedFile[], use: FileUse | "Anything") => Promise<Answer<LinkValue<"files.pick">>>

interface EditorLinkDependencies {
  readonly knowsScenes?: (view: object) => boolean
  /** The only origin whose pages are answered. */
  readonly origin: string
  /** True while the product confirms the member. */
  readonly admits: () => boolean
  readonly workbench: string
  readonly place: () => Promise<string>
  /** Whether the founder used the page in a view last, and not an agent, whose clicks look the same to the page. */
  readonly isFoundersTurn: (view: object) => boolean
  /** Gives the page that says hello a new address for the files, until its view leaves it. */
  readonly media: { open(view: object): string, close(view: object): void }
  /** Nothing when this Workbench offers no video tools. */
  readonly tools: () => PageTools | undefined
  /** Whether Chromium can use the computer's graphics processor. */
  readonly hasChip?: () => boolean | undefined
  readonly freeBytes?: () => number | undefined
  /** What this Workbench can do. The page hears of exactly these. */
  readonly abilities: { readonly [Kind in Ability]?: AbilityAnswers<Kind> }
  /** Takes files that were dropped on the page. Comes with the ability "recordings". */
  readonly takeDropped?: TakeDropped
  /** The same for files of every kind. Comes with the ability "files". */
  readonly takeDroppedFor?: TakeDroppedFor
  /** Hears why a question was not answered. The page never does: the cause may name folders of the member. */
  readonly failed: (error: unknown) => void
}

/** Answers the pages of the product that edits videos, and nobody else. */
export class EditorLinkDesk {
  readonly #deps: EditorLinkDependencies
  readonly #waiting = new Set<() => void>()
  readonly #views = new Set<WebContents>()

  constructor(deps: EditorLinkDependencies) {
    this.#deps = deps
  }

  /** Listens to one view of the product for as long as it is open. */
  attach(contents: WebContents): void {
    const asker = ({ senderFrame }: IpcMainInvokeEvent, isPressed: boolean): Asker => {
      if (!senderFrame) throw new Error("The page that asked is gone")
      return { isMainFrame: senderFrame === contents.mainFrame, origin: senderFrame.origin, isPressed, view: contents }
    }
    contents.ipc.handle(EDITOR_CHANNEL.ask, (event, question: unknown, isPressed: unknown) => this.#answered(async () => this.answer(question, asker(event, isPressed === true))))
    contents.ipc.handle(EDITOR_CHANNEL.drop, (event, files: unknown, use: unknown) => this.#answered(async () => this.drop(files, use, asker(event, true))))
    this.#views.add(contents)
    // Whatever page comes next has to say hello itself before it reads a file.
    contents.on("did-navigate", () => this.#deps.media.close(contents))
    // One that crashed says nothing more, and stays until it is loaded again. What was opened for it would go on without it.
    contents.on("render-process-gone", () => this.#deps.media.close(contents))
    contents.once("destroyed", () => {
      this.#views.delete(contents)
      this.#deps.media.close(contents)
    })
  }

  /** Tells the product's own pages something that nobody asked for. @param view The one that alone hears it. Missing when it is for all of them. */
  tell(event: LinkEvent, view?: object): void {
    if (!this.#deps.admits()) return
    const message = JSON.stringify(linkEventSchema.parse(event))
    // The view also shows the product's sign-in, which hears nothing.
    for (const contents of this.#views) {
      if (view !== undefined && contents !== view) continue
      // A page that crashed has no origin to ask for until it is loaded again.
      if (contents.mainFrame.isDestroyed() || contents.mainFrame.origin !== this.#deps.origin) continue
      if (this.#deps.knowsScenes?.(contents) === false) {
        if (event.kind === "person" || event.kind === "personTools" || event.kind === "agentWords" || event.kind === "ahead" || event.kind === "scenes.ended") continue
        if (event.kind === "exportAgain" || event.kind === "copy" && event.copy === "Hdr") continue
        if (event.kind === "exports") {
          contents.send(EDITOR_CHANNEL.event, JSON.stringify({ ...event, exports: releasedList(event.exports) }))
          continue
        }
      }
      contents.send(EDITOR_CHANNEL.event, message)
    }
  }

  /** Hands a port to the page that asked for it, and to no other. @param about Tells the page which one it is. */
  hand({ view }: Asker, about: PortNote, port: MessagePortMain): void {
    const contents = [...this.#views].find(candidate => candidate === view)
    if (!contents || contents.mainFrame.isDestroyed() || contents.mainFrame.origin !== this.#deps.origin || !this.#deps.admits()) {
      port.close()
      throw new Error("The page that asked for a port is gone")
    }
    contents.mainFrame.postMessage(EDITOR_CHANNEL.port, about, [port])
  }

  /** Something may have changed about the member, so whoever waits for it looks again. */
  memberChanged(): void {
    for (const look of [...this.#waiting]) look()
  }

  /** Rejects for a page that may not ask, and for a question that breaks the contract. */
  async answer(question: unknown, asker: Asker): Promise<string> {
    this.#requireOwn(asker)
    if (typeof question !== "string" || question.length > LINK_LIMIT) throw new Error("Refused a question that is no text or too long")
    const { do: name, with: input } = questionSchema.parse(JSON.parse(question))
    if (name === "hello") await this.#confirmed()
    else this.#requireMember()
    const answer = JSON.stringify(await this.#run(name, input, asker))
    if (answer.length > LINK_LIMIT) throw new Error(`The answer to ${name} is too long`)
    return answer
  }

  /** Takes files that somebody dropped on the page, and answers like "recordings.pick", or like "files.pick" when the page says what they are for. */
  async drop(files: unknown, use: unknown, asker: Asker): Promise<string> {
    this.#requireOwn(asker)
    this.#requireMember()
    const { takeDropped, takeDroppedFor } = this.#deps
    const [dropped, wanted] = [droppedSchema.parse(files), dropUseSchema.parse(use)]
    const [answer, { value }] = wanted === undefined
      ? [await takeDropped?.(dropped) ?? UNSUPPORTED, EDITOR_QUESTIONS["recordings.pick"]]
      : [await takeDroppedFor?.(dropped, wanted) ?? UNSUPPORTED, EDITOR_QUESTIONS["files.pick"]]
    return JSON.stringify(answer.ok ? { ok: true, value: value.parse(answer.value) } : answer)
  }

  async #answered(work: () => Promise<string>): Promise<string> {
    try {
      return await work()
    } catch (error) {
      this.#deps.failed(error)
      // eslint-disable-next-line preserve-caught-error -- Electron hands the whole error to the page, and the cause may name folders.
      throw new Error("Workbench could not answer. Its log names the cause.")
    }
  }

  #requireOwn({ isMainFrame, origin }: Asker): void {
    if (!isMainFrame || origin !== this.#deps.origin) throw new Error("Refused a question from another page")
  }

  #requireMember(): void {
    if (!this.#deps.admits()) throw new Error("Refused a question before the product confirmed the member")
  }

  async #run(name: string, input: unknown, asker: Asker): Promise<Answer<unknown>> {
    // A page that is newer than this Workbench may ask what it doesn't know.
    if (!isKnown(name)) return UNSUPPORTED
    const { with: expected, value } = EDITOR_QUESTIONS[name]
    // Neither a page by itself, nor a script in it, nor an agent that clicks there may steer an agent of the founder.
    if ("byPress" in EDITOR_QUESTIONS[name] && !(asker.isPressed && this.#deps.isFoundersTurn(asker.view))) throw new Error(`Refused ${name}, which the founder didn't press`)
    const run = name === "hello" ? () => this.#hello(asker) : this.#answers[name]
    if (!run) return UNSUPPORTED
    // The table pairs each name with its own schema, which TypeScript can't follow through a variable name.
    const answer = await (run as (input: unknown, asker: Asker) => Promise<Answer<unknown>>)(expected.parse(input), asker)
    if (!answer.ok) return answer
    const checked: unknown = value.parse(answer.value)
    if (name === "exports.list" && this.#deps.knowsScenes?.(asker.view) === false) {
      return { ok: true, value: releasedList(EDITOR_QUESTIONS["exports.list"].value.parse(checked)) }
    }
    return { ok: true, value: checked }
  }

  get #answers(): { readonly [Name in QuestionName]?: Run<Name> } {
    // The groups offered in hello are exactly the groups the page can ask.
    const answers: { [Name in QuestionName]?: Run<Name> } = {}
    for (const group of Object.values(this.#deps.abilities)) Object.assign(answers, group)
    return answers
  }

  async #hello({ view }: Asker): Promise<Answer<Hello>> {
    const { abilities, workbench, place, media, tools } = this.#deps
    return { ok: true, value: { version: EDITOR_LINK_VERSION, abilities: Object.keys(abilities), workbench, place: await place(), media: media.open(view), tools: tools() ?? null, hasChip: this.#deps.hasChip?.(), freeBytes: this.#deps.freeBytes?.() } }
  }

  async #confirmed(): Promise<void> {
    if (this.#deps.admits()) return
    const { promise, resolve, reject } = Promise.withResolvers<undefined>()
    const look = () => { if (this.#deps.admits()) resolve(undefined) }
    const late = setTimeout(() => reject(new Error("The product didn't confirm the member in time")), MEMBER_WAIT_MS)
    this.#waiting.add(look)
    try {
      await promise
    } finally {
      clearTimeout(late)
      this.#waiting.delete(look)
    }
  }
}

const UNSUPPORTED: Answer<never> = { ok: false, problem: { code: "Unsupported" } }

function isKnown(name: string): name is QuestionName {
  return Object.hasOwn(EDITOR_QUESTIONS, name)
}
