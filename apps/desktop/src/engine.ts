import { isMainThread, parentPort as line, Worker } from "node:worker_threads"

import { serveEngine, serveSoundParts, type PiecePort } from "@workbench/video-engine/serve"
import type { MessagePortMain } from "electron"

const forPieces = (port: MessagePortMain): PiecePort => ({
  hear: (take, ended) => {
    port.on("message", ({ data }) => take(data))
    port.on("close", ended)
    port.start()
  },
  taken: () => port.postMessage("taken"),
  close: () => port.close(),
})

// The program of the video engine, a process of its own beside the window. It is given the folder of the video tools. For the parts
// of a film's sound it starts itself again, as a thread.
if (isMainThread) {
  const { parentPort } = process
  const [toolsFolder] = process.argv.slice(2)
  if (toolsFolder === undefined) throw new Error("The video engine was started without the video tools")
  await serveEngine({
    hear: listener => { parentPort.on("message", ({ data, ports: [port] }) => listener(data, port && forPieces(port))) },
    say: answer => parentPort.postMessage(answer),
    startSoundThread: () => new Worker(new URL(import.meta.url)),
  }, toolsFolder)
  process.exit(0)
} else if (line) serveSoundParts(line)
