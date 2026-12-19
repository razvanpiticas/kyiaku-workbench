import type { TerminalSize } from "@workbench/contracts"
import { expect, test, vi } from "vitest"

import { MAX_WAITING, Terminals, type StartProgram, type TerminalCommand } from "./terminals.ts"

const command: TerminalCommand = { file: "agent", args: [], env: {}, cwd: "/" }

function setup() {
  const published: string[] = []
  const sizes: TerminalSize[] = []
  let events: Parameters<StartProgram>[2] = { output: () => undefined, ended: () => undefined }
  const program = { write: vi.fn(), resize: vi.fn(), pause: vi.fn(), resume: vi.fn(), stop: vi.fn(() => events.ended(1)) }
  const terminals = new Terminals((_command, size, given) => {
    sizes.push(size)
    events = given
    return program
  }, (_terminal, data) => published.push(data))
  return { terminals, program, published, sizes, output: (data: string) => events.output(data), end: (code: number) => events.ended(code) }
}

test("passes input and output on, and answers the exit code", async () => {
  const { terminals, program, published, output, end } = setup()
  const running = terminals.run("one", command, new AbortController().signal)
  output("hello")
  terminals.write("one", "yes\r")
  end(3)
  expect(await running).toBe(3)
  expect(published).toEqual(["hello"])
  expect(program.write).toHaveBeenCalledExactlyOnceWith("yes\r")
})

test("a program that prints faster than the window draws is paused until it caught up", async () => {
  const { terminals, program, output, end } = setup()
  const running = terminals.run("one", command, new AbortController().signal)
  output("x".repeat(MAX_WAITING))
  expect(program.pause).not.toHaveBeenCalled()
  output("x")
  output("x")
  expect(program.pause).toHaveBeenCalledOnce()
  terminals.acknowledge("one", 10)
  expect(program.resume).not.toHaveBeenCalled()
  terminals.acknowledge("one", MAX_WAITING)
  expect(program.resume).toHaveBeenCalledOnce()
  end(0)
  await running
})

test("cancelling closes the terminal and rejects once it is gone", async () => {
  const { terminals, program } = setup()
  const controller = new AbortController()
  const running = terminals.run("one", command, controller.signal)
  controller.abort()
  await expect(running).rejects.toThrow()
  expect(program.stop).toHaveBeenCalledOnce()
  terminals.write("one", "late")
  expect(program.write).not.toHaveBeenCalled()
})

test("the next terminal starts at the size the window has now", async () => {
  const { terminals, program, sizes, end } = setup()
  const size = { columns: 47, rows: 30 }
  const running = terminals.run("one", command, new AbortController().signal)
  terminals.resize("one", size)
  expect(program.resize).toHaveBeenCalledExactlyOnceWith(size)
  end(0)
  await running
  const next = terminals.run("two", command, new AbortController().signal)
  expect(sizes.at(-1)).toEqual(size)
  end(0)
  await next
})
