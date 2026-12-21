import { QUESTION_STATE, REVEAL, type ConsoleList, type ConsoleQuestion, type LatestOpening, type Receipt } from "@workbench/contracts"
import { useEffect, useRef, useState, type RefObject } from "react"

import { keepInView } from "./keep-in-view.ts"
import { terminalViews } from "./terminal-views.ts"

/** Where the member left the messages of each tab, and what was newest then. */
const left = new Map<string, { readonly top: number, readonly key: string }>()

/** Moves the keyboard between the terminal and the messages, as F6 moves it between the parts of a window. */
export const MESSAGES_KEY = "F6"

type Message =
  | { readonly kind: "record", readonly at: number, readonly id: string, readonly receipt: Receipt }
  | { readonly kind: "list", readonly at: number, readonly id: string, readonly list: ConsoleList, readonly rows: readonly Receipt[] }
  | { readonly kind: "question", readonly at: number, readonly id: string, readonly question: ConsoleQuestion }

interface MessagesProps {
  /** The tab of the console. */
  readonly session: string
  /** Who asks, by the agent's name. */
  readonly agent: string
  readonly receipts: readonly Receipt[]
  readonly lists: readonly ConsoleList[]
  readonly questions: readonly ConsoleQuestion[]
  readonly latest: LatestOpening | undefined
  /** The record that is outlined. The line starts beside its title. */
  readonly traced: string | undefined
  readonly source: RefObject<HTMLSpanElement | null>
}

/**
 * What the agent put into the console beside its terminal: the records that the products confirmed, its lists and its
 * questions, in the order they came. Everything here is data, set as text. Nothing comes from the terminal.
 */
export function Messages({ session, agent, receipts, lists, questions, latest, traced, source }: MessagesProps) {
  const strip = useRef<HTMLOListElement>(null)
  const messages = messagesOf(receipts, lists, questions)
  const newest = messages.at(-1)?.id
  // What the member opened stays open until the next message comes. The keyboard stays on the message that the member opened or folded.
  const [opened, open] = useState<{ readonly newest: string | undefined, readonly ids: ReadonlySet<string>, readonly pressed?: string }>({ newest, ids: new Set() })
  const unfolded = opened.newest === newest ? opened.ids : new Set<string>()
  const pressed = opened.newest === newest ? opened.pressed : undefined
  const unfold = (id: string, on: boolean) => open({ newest, ids: new Set([...unfolded].filter(other => other !== id).concat(on ? [id] : [])), pressed: id })
  const shown = new Set([traced, latest?.operationId])
  /** The newest message, a question that waits and the one with the record on screen are always whole. */
  const isWhole = (message: Message) => message.id === newest || unfolded.has(message.id)
    || (message.kind === "question" && message.question.state === QUESTION_STATE.open)
    || (message.kind === "record" && shown.has(message.id))
    || (message.kind === "list" && message.rows.some(row => shown.has(row.operationId)))
  const [opening, openedOperation] = [latest?.opening, latest?.operationId]
  const key = `${newest}/${opening ?? 0}`
  const before = useRef<{ newest: string | undefined, opening: number | undefined }>(undefined)
  // A new message comes into view, and so does a record that was opened since. The member can scroll either away.
  // Only these values count: every state of the host brings a new object, and keeping in view again for it would put
  // the list back where its own scrolling had left it before the message grew, below its explanation.
  useEffect(() => {
    const element = strip.current
    if (!element) return
    const last = before.current
    const opened = last !== undefined && last.newest === newest && last.opening !== opening && openedOperation !== undefined
    before.current = { newest, opening }
    const item = (opened ? element.querySelector<HTMLElement>(`[data-operation="${openedOperation}"]`) : undefined) ?? element.lastElementChild
    if (!(item instanceof HTMLElement)) return
    const kept = left.get(session)
    // A scroll counts for the key it happened under. The event comes after the list's own scrolling, sometimes after
    // the next render: counted for that one, it would put a grown message back where it was before it grew.
    const remember = () => left.set(session, { top: element.scrollTop, key })
    element.addEventListener("scroll", remember)
    const stop = keepInView(element, item, () => item.querySelector<HTMLElement>(".reason") ?? item.querySelector<HTMLElement>(".row span") ?? item, kept?.key === key ? kept.top : undefined)
    return () => {
      element.removeEventListener("scroll", remember)
      stop()
    }
  }, [session, key, newest, opening, openedOperation])
  useEffect(() => {
    const hear = (event: KeyboardEvent) => {
      const element = strip.current
      if (event.key !== MESSAGES_KEY || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || !element) return
      const active = document.activeElement
      const inside = element.contains(active)
      // A press that took the last focused button away leaves the keyboard nowhere.
      if (!inside && !active?.closest(".terminal-pane") && active !== document.body) return
      event.preventDefault()
      event.stopPropagation()
      if (inside) return terminalViews.focus(session)
      const waiting = element.querySelector<HTMLButtonElement>("[data-open] button:enabled")
      const buttons = element.querySelectorAll<HTMLButtonElement>("button:enabled")
      ;(waiting ?? buttons[buttons.length - 1] ?? element).focus()
    }
    document.addEventListener("keydown", hear, true)
    return () => document.removeEventListener("keydown", hear, true)
  }, [session])
  return <ol
    className="strip" ref={strip} aria-label={`Messages of ${agent}`} aria-live="polite" tabIndex={-1}
    title={`${MESSAGES_KEY} moves between the terminal and the messages`}
    onKeyDown={event => {
      if (event.key !== "Escape") return
      event.preventDefault()
      terminalViews.focus(session)
    }}
  >
    {messages.map(message => {
      const whole = isWhole(message)
      // An older message that the member opened can be folded again.
      const folding = message.id !== newest && unfolded.has(message.id) ? () => unfold(message.id, false) : undefined
      const focused = pressed === message.id
      switch (message.kind) {
        case "record": return <li key={message.id} data-operation={message.id}>
          <div className={whole ? "card" : "card folded"}>
            <Record receipt={message.receipt} traced={traced} source={source} whole={whole} onShow={() => unfold(message.id, true)} />
          </div>
        </li>
        case "list": return <li key={message.id}>
          {whole
            ? <section className="card" aria-label={message.list.title}>
              <ListHeader list={message.list} count={message.rows.length} onFold={folding} focused={focused} />
              <ul>{message.rows.map(row => <li key={row.operationId} data-operation={row.operationId}><Record receipt={row} traced={traced} source={source} whole /></li>)}</ul>
            </section>
            : <div className="card folded"><ListHeader list={message.list} count={message.rows.length} onOpen={() => unfold(message.id, true)} focused={focused} /></div>}
        </li>
        case "question": return <li key={message.id} data-open={message.question.state === QUESTION_STATE.open || undefined}>
          {whole
            ? <Question question={message.question} agent={agent} session={session} onFold={folding} focused={focused} />
            : <div className="card folded"><FoldedQuestion question={message.question} onOpen={() => unfold(message.id, true)} focused={focused} /></div>}
        </li>
      }
    })}
  </ol>
}

function messagesOf(receipts: readonly Receipt[], lists: readonly ConsoleList[], questions: readonly ConsoleQuestion[]): Message[] {
  return [
    ...receipts.filter(({ list }) => list === undefined).map(receipt => ({ kind: "record", at: receipt.at, id: receipt.operationId, receipt }) as const),
    ...lists.map(list => ({ kind: "list", at: list.at, id: list.id, list, rows: receipts.filter(receipt => receipt.list === list.id) }) as const),
    ...questions.map(question => ({ kind: "question", at: question.at, id: question.id, question }) as const),
  ].sort((one, other) => one.at - other.at)
}

/** "2 records" */
function countOf(count: number): string {
  return `${count} ${count === 1 ? "record" : "records"}`
}

interface ListHeaderProps {
  readonly list: ConsoleList
  readonly count: number
  /** Set while the list is folded to this one line. */
  readonly onOpen?: () => void
  /** Set while an older list is open. */
  readonly onFold?: (() => void) | undefined
  /** The member just opened or folded it, and the keyboard stays there. */
  readonly focused: boolean
}

/** A list's title and the number of its records. Folded, it is the whole list, and a press opens it. */
function ListHeader({ list: { title, summary }, count, onOpen, onFold, focused }: ListHeaderProps) {
  const toggle = onOpen ?? onFold
  const aside = onOpen ? countOf(count) : summary ?? countOf(count)
  const words = <><span>{title}</span><span>{aside}</span></>
  if (!toggle) return <header>{words}</header>
  return <header>
    <button
      type="button" className="fold" aria-expanded={onOpen === undefined} aria-label={`${title}, ${aside}`} autoFocus={focused}
      title={onOpen ? "Open the list" : "Fold the list to one line"} onClick={toggle}
    >{words}</button>
  </header>
}

interface RecordProps {
  readonly receipt: Receipt
  readonly traced: string | undefined
  readonly source: RefObject<HTMLSpanElement | null>
  /** Folded, a change is one line without what stands below it. */
  readonly whole: boolean
  readonly onShow?: () => void
}

/** One record: a press opens its page and outlines it. A saved one says what was saved. */
function Record({ receipt: { operationId, label, project, code, title, state, saved, reveal, note }, traced, source, whole, onShow }: RecordProps) {
  const where = `${label}${project !== undefined ? ` / ${project}` : ""}`
  const done = saved ? `${saved.verb} ${sentence(saved.fields)} in ${where}`.replace(/\s+/g, " ") : state
  // The title names the button. A screen reader reads the rest as its description, which the pointer shows too.
  const hint = [code ?? label, done, `Show this record in ${where}`].filter(part => part !== undefined).join(" · ")
  return <>
    <button type="button" className="row" aria-label={title} title={hint} data-traced={operationId === traced || undefined} data-saved={saved ? true : undefined}
      onClick={() => {
        onShow?.()
        void window.workbench.show(operationId)
      }}>
      <code>{code ?? label}</code>
      <span ref={operationId === traced ? source : undefined}>{title}</span>
      {(saved?.verb ?? state) !== undefined && <em className={saved ? "pill saved" : "pill"}>{saved?.verb ?? state}</em>}
    </button>
    {whole && reveal === REVEAL.opening && <p className="note">Opening…</p>}
    {whole && note !== undefined && <p className="note"><span className="reason">{note}</span></p>}
  </>
}

/** Title, description and priority */
function sentence(names: readonly string[]): string {
  return [names.slice(0, -1).join(", "), ...names.slice(-1)].filter(Boolean).join(" and ")
}

interface QuestionProps {
  readonly question: ConsoleQuestion
  readonly agent: string
  readonly session: string
  /** Set while an older question is open. */
  readonly onFold?: (() => void) | undefined
  readonly focused: boolean
}

/** An answer gives the keyboard back to the terminal, where the agent goes on. */
function Question({ question: { id, question, options, state, answer }, agent, session, onFold, focused }: QuestionProps) {
  const open = state === QUESTION_STATE.open
  const heading = `${id}-question`
  return <div className="card question" role="group" aria-labelledby={heading}>
    {onFold
      ? <p><button type="button" className="fold" id={heading} aria-expanded autoFocus={focused} title="Fold the question to one line" onClick={onFold}>{question}</button></p>
      : <p id={heading}>{question}</p>}
    <div className="ways">
      {options.map((option, index) => <button
        key={option} type="button" disabled={!open} aria-pressed={answer === index}
        className={(open ? index === 0 : answer === index) ? "primary" : "outlined"}
        onClick={() => {
          void window.workbench.answer(id, index)
          terminalViews.focus(session)
        }}
      >{option}</button>)}
    </div>
    {state === QUESTION_STATE.answered && <small>{agent} has the answer.</small>}
    {state === QUESTION_STATE.withdrawn && <small>{agent} no longer waits for an answer.</small>}
  </div>
}

interface FoldedQuestionProps {
  readonly question: ConsoleQuestion
  readonly onOpen: () => void
  readonly focused: boolean
}

/** A question that no longer waits, in one line with its answer. */
function FoldedQuestion({ question: { question, options, answer }, onOpen, focused }: FoldedQuestionProps) {
  const chosen = answer === undefined ? "No answer" : `Answered ${options[answer] ?? ""}`
  return <button type="button" className="row fold" aria-expanded={false} aria-label={`${question} ${chosen}`} autoFocus={focused} title="Open the question" onClick={onOpen}>
    <span>{question}</span>
    <em className="pill">{answer === undefined ? "No answer" : options[answer]}</em>
  </button>
}
