// Runs a copy of a real agent without an account. Codex calls tools without its model. Claude Code can't, so a local
// server plays its model and asks for exactly the tool that a test named.
import { spawn } from "node:child_process"
import { createServer } from "node:http"
import { createInterface } from "node:readline"

const SERVER = "workbench"

/** Answers like an MCP client, with the real program in between. `args` are the ones Workbench started the agent with. */
export function runReal(agent, file, args) {
  return agent === "claude" ? claude(file, args) : codex(file, args)
}

async function codex(file, args) {
  const child = spawn(file, [...args.filter(arg => arg !== "--no-daemon"), "app-server"], { stdio: ["pipe", "pipe", "ignore"] })
  const waiting = new Map()
  let lastId = 0
  createInterface({ input: child.stdout }).on("line", line => {
    const { id, result, error } = JSON.parse(line)
    waiting.get(id)?.(error ? { failed: error.message } : result)
    waiting.delete(id)
  })
  const request = (method, params) => new Promise(resolve => {
    waiting.set(++lastId, resolve)
    child.stdin.write(`${JSON.stringify({ id: lastId, method, params })}\n`)
  })
  await request("initialize", { clientInfo: { name: "workbench-test", version: "1" } })
  child.stdin.write(`${JSON.stringify({ method: "initialized" })}\n`)
  const { thread } = await request("thread/start", { ephemeral: true })
  return {
    callTool: ({ name, arguments: input }) => request("mcpServer/tool/call", { threadId: thread.id, server: SERVER, tool: name, arguments: input }),
    listTools: async () => {
      const { data } = await request("mcpServerStatus/list", {})
      return { tools: Object.values(data.find(({ name }) => name === SERVER)?.tools ?? {}), servers: data.map(({ name, runtimeStatus, tools }) => ({ name, runtimeStatus, tools: Object.keys(tools).length })) }
    },
    close: async () => void child.kill(),
  }
}

async function claude(file, args) {
  let asked
  let answered
  let offered = []
  const model = createServer((request, response) => {
    let body = ""
    request.on("data", data => { body += data })
    request.on("end", () => {
      const { messages = [], tools = [] } = body ? JSON.parse(body) : {}
      const last = messages.at(-1)?.content
      const result = Array.isArray(last) ? last.find(({ type }) => type === "tool_result") : undefined
      if (tools.some(({ name }) => name.startsWith(`mcp__${SERVER}__`))) offered = tools.map(({ name }) => name)
      if (result) answered?.({ content: typeof result.content === "string" ? [{ type: "text", text: result.content }] : result.content, isError: result.is_error ?? false })
      // Claude Code also asks its model for titles and the like, without offering any tool.
      const call = asked && !result && offered.length > 0 && tools.length > 0 ? asked : undefined
      if (call) asked = undefined
      reply(response, call
        ? { start: { type: "tool_use", id: `toolu_${Date.now()}`, name: `mcp__${SERVER}__${call.name}`, input: {} }, delta: { type: "input_json_delta", partial_json: JSON.stringify(call.input) }, stop: "tool_use" }
        : { start: { type: "text", text: "" }, delta: { type: "text_delta", text: "Done." }, stop: "end_turn" })
    })
  })
  await new Promise(resolve => model.listen(0, "127.0.0.1", resolve))
  const child = spawn(file, [...args, "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--allowedTools", `mcp__${SERVER}__*`], {
    stdio: ["pipe", "pipe", "ignore"],
    env: {
      ...process.env, ANTHROPIC_BASE_URL: `http://127.0.0.1:${model.address().port}`, ANTHROPIC_AUTH_TOKEN: "none",
      DISABLE_AUTOUPDATER: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", ENABLE_TOOL_SEARCH: "false",
    },
  })
  let servers = []
  let finished
  createInterface({ input: child.stdout }).on("line", line => {
    const { type, subtype, mcp_servers: found } = JSON.parse(line)
    if (type === "system" && subtype === "init") servers = found
    if (type === "result") finished?.()
  })
  const turn = async call => {
    asked = call
    const done = new Promise(resolve => { finished = resolve })
    const answer = new Promise(resolve => { answered = resolve })
    child.stdin.write(`${JSON.stringify({ type: "user", message: { role: "user", content: "Go on." } })}\n`)
    const value = call ? await answer : undefined
    await done
    return value
  }
  return {
    callTool: ({ name, arguments: input }) => turn({ name, input }),
    listTools: async () => {
      await turn(undefined)
      return { tools: offered.filter(name => name.startsWith(`mcp__${SERVER}__`)).map(name => ({ name: name.slice(`mcp__${SERVER}__`.length) })), servers }
    },
    close: async () => {
      child.kill()
      model.close()
    },
  }
}

/** One streamed answer of the Messages API with a single block. */
function reply(response, { start, delta, stop }) {
  const usage = { input_tokens: 1, output_tokens: 1 }
  response.writeHead(200, { "content-type": "text/event-stream" })
  for (const event of [
    { type: "message_start", message: { id: `msg_${Date.now()}`, type: "message", role: "assistant", model: "scripted", content: [], stop_reason: null, stop_sequence: null, usage } },
    { type: "content_block_start", index: 0, content_block: start },
    { type: "content_block_delta", index: 0, delta },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: stop, stop_sequence: null }, usage },
    { type: "message_stop" },
  ]) response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
  response.end()
}
