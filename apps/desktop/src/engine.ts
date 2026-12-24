import { serveEngine, type PiecePort } from "@workbench/video-engine/serve"
import type { MessagePortMain } from "electron"

/** The program of the video engine, a process of its own beside the window. It is given the folder of the video tools. */
const { parentPort } = process
const [toolsFolder] = process.argv.slice(2)
if (toolsFolder === undefined) throw new Error("The video engine was started without the video tools")

const forPieces = (port: MessagePortMain): PiecePort => ({
  hear: (take, ended) => {
    port.on("message", ({ data }) => take(data))
    port.on("close", ended)
    port.start()
  },
  taken: () => port.postMessage("taken"),
  close: () => port.close(),
})

await serveEngine({
  hear: listener => { parentPort.on("message", ({ data, ports: [port] }) => listener(data, port && forPieces(port))) },
  say: answer => parentPort.postMessage(answer),
}, toolsFolder)
process.exit(0)
