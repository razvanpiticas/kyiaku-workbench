import type { MarkStyleName, PageKey } from "@workbench/contracts"

/** Where the page on screen is. */
export interface PageView {
  readonly address: string
  readonly title: string
  readonly width: number
  readonly height: number
  readonly scrollTop: number
  readonly scrollHeight: number
}

export interface PageText {
  readonly text: string
  /** False when the limits left something out. */
  readonly complete: boolean
}

export interface PageImage {
  readonly mimeType: string
  /** Base64. */
  readonly data: string
}

/** Why no picture was taken. Unknown means that the page embeds something nobody can look into. */
export type PictureProblem = "secret" | "unknown" | "tooLarge"

/** Something on the page as somebody calls it: the name of a control, words that stand there, a record's id, or its place. */
export interface Named {
  readonly by: "name" | "text" | "record" | "place"
  readonly words: string
  /** Which one, counted from the top, when several fit. */
  readonly nth?: number
}

/** A control of the latest reading, or anything that can be called by its name. */
export type Target = Named | { readonly reading: number, readonly index: number }

/** Why something on the page couldn't be used. `format` is a value that the field doesn't take. */
export type ControlProblem = "stale" | "missing" | "several" | "secret" | "hidden" | "disabled" | "unsupported" | "format"

/** The page of one product, as the host can use it. */
export interface PageDriver {
  /** Names the document and its place in the site. Nothing comes back for a page that isn't the product's own content. */
  document(signal: AbortSignal): Promise<string | undefined>
  view(signal: AbortSignal): Promise<PageView>
  /** Numbers the controls it finds. Only the latest reading's controls can be used. */
  read(reading: number, limits: { readonly bytes: number, readonly handles: number }, signal: AbortSignal): Promise<PageText>
  capture(maxBytes: number, signal: AbortSignal): Promise<PageImage | PictureProblem>
  click(target: Target, signal: AbortSignal): Promise<ControlProblem | "done">
  type(target: Target, text: string, signal: AbortSignal): Promise<ControlProblem | "done">
  /** Refused while the keyboard is in a field for a password, code or card. */
  press(key: PageKey, signal: AbortSignal): Promise<"secret" | "done">
  scroll(deltaY: number, signal: AbortSignal): Promise<void>
  /** Brings it into view, and calls it in a way that finds it again after the site drew it anew. */
  locate(target: Target, signal: AbortSignal): Promise<Named | ControlProblem>
  /** Resolves once the page drew what it has and waits for no answer, or has waited long enough. True when it was busy. */
  rest(signal: AbortSignal): Promise<boolean>
  /** True while the page waits for an answer that may change what it shows. */
  readonly isBusy: boolean
  /** What the request of the site that was stopped since somebody asked would have done. Only the member may do that. */
  takeStopped(): string | undefined
}

export interface PageDrivers {
  open(product: string): PageDriver
  /** Numbers the next reading. The sessions share the pages, so no two readings of them have the same number. */
  nextReading(): number
  /** Lets go of every page. */
  release(): void
}

/** The marks that the agents of several sessions draw on the sites. */
export interface PageMarks {
  /** Draws a mark on the product's page for one session, and answers whether the member sees it. */
  add(product: string, session: string, mark: { readonly named: Named, readonly style: MarkStyleName }, signal: AbortSignal): Promise<{ readonly id: string, readonly shown: boolean }>
  /** Takes one mark of a session away, or all of them. Answers how many went. */
  remove(session: string, id?: string): Promise<number>
}
