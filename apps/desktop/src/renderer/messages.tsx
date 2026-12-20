import { QUESTION_STATE, REVEAL, type ConsoleList, type ConsoleQuestion, type LatestOpening, type Receipt } from "@workbench/contracts"
import { useEffect, useRef, type RefObject } from "react"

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
  const key = `${newest}/${latest?.opening ?? 0}`
  const before = useRef<{ newest: string | undefined, opening: number | undefined }>(undefined)
  // A new message comes into view, and so does a record that was opened since. The member can scroll either away.
  useEffect(() => {
    const element = strip.current
    if (!element) return
    const last = before.current
    const opened = last !== undefined && last.newest === newest && last.opening !== latest?.opening && latest !== undefined
    before.current = { newest, opening: latest?.opening }
    const item = (opened ? element.querySelector<HTMLElement>(`[data-operation="${latest.operationId}"]`) : undefined) ?? element.lastElementChild
    if (!(item instanceof HTMLElement)) return
    const kept = left.get(session)
    return keepInView(element, item, () => item.querySelector<HTMLElement>(".reason") ?? item.querySelector<HTMLElement>(".row span") ?? item, kept?.key === key ? kept.top : undefined)
  }, [session, key, newest, latest])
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
    onScroll={({ currentTarget }) => left.set(session, { top: currentTarget.scrollTop, key })}
    onKeyDown={event => {
      if (event.key !== "Escape") return
      event.preventDefault()
      terminalViews.focus(session)
    }}
  >
    {messages.map(message => {
      switch (message.kind) {
        case "record": return <li key={message.id} data-operation={message.id}>
          <div className="card"><Record receipt={message.receipt} traced={traced} source={source} /></div>
        </li>
        case "list": return <li key={message.id}>
          <section className="card" aria-label={message.list.title}>
            <header><span>{message.list.title}</span>{message.list.summary !== undefined && <span>{message.list.summary}</span>}</header>
            <ul>{message.rows.map(row => <li key={row.operationId} data-operation={row.operationId}><Record receipt={row} traced={traced} source={source} /></li>)}</ul>
          </section>
        </li>
        case "question": return <li key={message.id} data-open={message.question.state === QUESTION_STATE.open || undefined}>
          <Question question={message.question} agent={agent} session={session} />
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

interface RecordProps {
  readonly receipt: Receipt
  readonly traced: string | undefined
  readonly source: RefObject<HTMLSpanElement | null>
}

/** One record: a press opens its page and outlines it. A saved one says what was saved. */
function Record({ receipt: { operationId, label, project, code, title, state, saved, reveal, note }, traced, source }: RecordProps) {
  const where = `${label}${project !== undefined ? ` / ${project}` : ""}`
  const done = saved ? `${saved.verb} ${sentence(saved.fields)} in ${where}`.replace(/\s+/g, " ") : state
  // The title names the button. A screen reader reads the rest as its description, which the pointer shows too.
  const hint = [code ?? label, done, `Show this record in ${where}`].filter(part => part !== undefined).join(" · ")
  return <>
    <button type="button" className="row" aria-label={title} title={hint} data-traced={operationId === traced || undefined} data-saved={saved ? true : undefined}
      onClick={() => void window.workbench.show(operationId)}>
      <code>{code ?? label}</code>
      <span ref={operationId === traced ? source : undefined}>{title}</span>
      {(saved?.verb ?? state) !== undefined && <em className={saved ? "pill saved" : "pill"}>{saved?.verb ?? state}</em>}
    </button>
    {reveal === REVEAL.opening && <p className="note">Opening…</p>}
    {note !== undefined && <p className="note"><span className="reason">{note}</span></p>}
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
}

/** An answer gives the keyboard back to the terminal, where the agent goes on. */
function Question({ question: { id, question, options, state, answer }, agent, session }: QuestionProps) {
  const open = state === QUESTION_STATE.open
  const heading = `${id}-question`
  return <div className="card question" role="group" aria-labelledby={heading}>
    <p id={heading}>{question}</p>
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
