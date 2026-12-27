import { createServer, type Server, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"

/** What somebody typed for the model, and nothing else: use this tool of that server. Both agents pass it on as it is. */
const REQUEST = /"call (\w+) (\w+)"/
/** Claude Code asks its model for the grey words that it puts into an empty line. */
const SUGGESTION = /Reply with ONLY the suggestion/
/** What a tool answers that waits for the project to be opened. */
const CLOSED = /ProjectClosed/

interface Body {
  readonly messages?: readonly { readonly content: unknown }[]
  readonly input?: readonly { readonly type?: string, readonly role?: string, readonly content?: unknown }[]
  readonly tools?: readonly { readonly name?: string }[]
}

/**
 * Plays the model of both real agents, so that their own programs run as a member sees them, without an account. A message
 * such as "call mentat list_work_items" makes it ask for that tool with the arguments of `inputs`, and again as long as the
 * tool says that the project is closed. Anything else, and the answer of a tool, gets "Done."
 */
export class Model {
  readonly #server: Server
  /** Arguments by tool. */
  readonly inputs = new Map<string, object>()
  /** Every text that reached the model, the member's messages among them. */
  readonly heard = new Set<string>()
  /** The error that every request gets in place of an answer, in the words of the provider. */
  refusal: { readonly headers?: Readonly<Record<string, string>>, readonly status: number, readonly body: object } | undefined
  #held: Promise<unknown> = Promise.resolve()

  private constructor() {
    this.#server = createServer((request, response) => {
      let text = ""
      request.on("data", data => { text += String(data) })
      request.on("end", () => void this.#answer(request.url ?? "", text ? JSON.parse(text) as Body : {}, response))
    })
  }

  static async start(): Promise<Model> {
    const model = new Model()
    await new Promise<void>(resolve => model.#server.listen(0, "127.0.0.1", resolve))
    return model
  }

  get address(): string {
    return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`
  }

  /** Keeps every answer back until the returned function runs, so the agents stay at work. */
  hold(): () => void {
    const held = Promise.withResolvers<undefined>()
    this.#held = held.promise
    return () => held.resolve(undefined)
  }

  stop(): void {
    this.#server.close()
    this.#server.closeAllConnections()
  }

  async #answer(url: string, body: Body, response: ServerResponse): Promise<void> {
    // Codex may send notes of its own after the member's words, so the last request counts unless a tool answered since.
    const said = (body.messages ?? body.input ?? []).map(item => JSON.stringify(item))
    const asked = said.findLastIndex(item => REQUEST.test(item))
    // An answer that stands with the request itself belongs to work that was stopped before it.
    const answers = said.slice(asked + 1).filter(item => /"type":"(tool_result|function_call_output)"/.test(item))
    const isAnswered = answers.length > 0 && !CLOSED.test(answers.at(-1) ?? "")
    for (const { content } of body.messages ?? body.input ?? []) {
      for (const part of Array.isArray(content) ? content as readonly { readonly text?: string }[] : [{ text: String(content) }]) if (part.text !== undefined) this.heard.add(part.text)
    }
    const [, server = "", tool = ""] = asked !== -1 && !isAnswered && body.tools?.length ? REQUEST.exec(said[asked] ?? "") ?? [] : []
    if (body.tools?.length) await this.#held
    if (this.refusal && body.tools?.length) {
      const { status, headers, body: reason } = this.refusal
      response.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(reason))
      return
    }
    response.writeHead(200, { "content-type": "text/event-stream" })
    const send = (event: { readonly type: string }) => response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    const input = JSON.stringify(this.inputs.get(tool) ?? {})
    const words = SUGGESTION.test(said.at(-1) ?? "") ? "make the second cut" : "Done."
    if (url.includes("/responses")) codex(send, server, tool, input)
    else claude(send, tool && `mcp__${server}__${tool}`, input, words)
    response.end()
  }
}

type Send = (event: { readonly type: string } & Readonly<Record<string, unknown>>) => void

function claude(send: Send, tool: string, input: string, words: string): void {
  const usage = { input_tokens: 1, output_tokens: 1 }
  send({ type: "message_start", message: { id: `msg_${Date.now()}`, type: "message", role: "assistant", model: "scripted", content: [], stop_reason: null, stop_sequence: null, usage } })
  send({ type: "content_block_start", index: 0, content_block: tool ? { type: "tool_use", id: `toolu_${crypto.randomUUID()}`, name: tool, input: {} } : { type: "text", text: "" } })
  send({ type: "content_block_delta", index: 0, delta: tool ? { type: "input_json_delta", partial_json: input } : { type: "text_delta", text: words } })
  send({ type: "content_block_stop", index: 0 })
  send({ type: "message_delta", delta: { stop_reason: tool ? "tool_use" : "end_turn", stop_sequence: null }, usage })
  send({ type: "message_stop" })
}

function codex(send: Send, server: string, tool: string, input: string): void {
  const id = `resp_${Date.now()}`
  const item = tool
    ? { type: "function_call", id: `fc_${id}`, call_id: crypto.randomUUID(), name: tool, namespace: `mcp__${server}`, arguments: input }
    : { type: "message", role: "assistant", id: `msg_${id}`, content: [{ type: "output_text", text: "Done." }] }
  send({ type: "response.created", response: { id } })
  send({ type: "response.output_item.done", output_index: 0, item })
  send({ type: "response.completed", response: { id, usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } })
}
