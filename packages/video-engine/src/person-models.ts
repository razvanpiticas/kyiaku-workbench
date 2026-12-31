import { createRequire } from "node:module"
import { availableParallelism } from "node:os"
import { join } from "node:path"

import type { Canvas, Flow, Matte } from "./cut-out.ts"

/** The two Longpipe XL graphs and BiRefNet portrait, pinned by packaging/person-tools. */
export const CLIP_CANVAS = { width: 1280, height: 768 }
export const PHOTO_CANVAS = { width: 1024, height: 1024 }
const MOVEMENT = { width: 80, height: 48 }
const MEAN = [0.485, 0.456, 0.406]
const DEVIATION = [0.229, 0.224, 0.225]

/** Only this part of ONNX Runtime is used. It is installed with the models at the founder's request. */
interface Tensor {
  readonly data: Float32Array
  dispose(): void
}
interface Inference {
  run(given: Record<string, Tensor>): Promise<Record<string, Tensor>>
  release(): Promise<void>
}
interface Runtime {
  readonly Tensor: new(type: "float32", data: Float32Array, shape: number[]) => Tensor
  readonly InferenceSession: { create(file: string, options: Record<string, unknown>): Promise<Inference> }
}

/** Resolve by absolute path so that a package that happens to lie outside the signed folder cannot be used. */
function runtimeIn(folder: string): Runtime {
  const entry = join(folder, "node_modules", "onnxruntime-node", "dist", "index.js")
  const loaded: unknown = createRequire(entry)(entry)
  if (typeof loaded !== "object" || !loaded || !("InferenceSession" in loaded) || !("Tensor" in loaded) || typeof loaded.Tensor !== "function") {
    throw new Error("The person tools are incomplete.")
  }
  return loaded as Runtime
}

/** One graph runs at a time in this process, leaving the rest of the computer to the editor. */
async function open(runtime: Runtime, file: string, processor: string, photograph: boolean): Promise<Inference> {
  return runtime.InferenceSession.create(file, {
    // A portrait runs once. Its largest tensors are 784 MiB each. Growing a CPU arena for them
    // can exceed the native allocator’s limit in an Electron utility process, even with RAM free.
    executionProviders: [photograph && processor === "cpu" ? { name: "cpu", useArena: false } : processor],
    executionMode: "sequential",
    enableCpuMemArena: !photograph,
    enableMemPattern: !photograph && processor === "cpu",
    intraOpNumThreads: Math.max(1, Math.min(6, availableParallelism() - 1)),
    interOpNumThreads: 1,
    logSeverityLevel: 3,
  })
}

async function infer(runtime: Runtime, session: Inference, given: { input: string, data: Float32Array, width: number, height: number }, output: string, length: number): Promise<Float32Array> {
  const { input, data, width, height } = given
  const tensor = new runtime.Tensor("float32", data, [1, data.length / (width * height), height, width])
  try {
    const received = await session.run({ [input]: tensor })
    try {
      const result = received[output]?.data
      if (!(result instanceof Float32Array) || result.length !== length || !result.every(Number.isFinite)) {
        throw new Error("The person tools couldn't make this picture.")
      }
      return result.slice()
    } finally {
      for (const result of Object.values(received)) result.dispose()
    }
  } finally {
    tensor.dispose()
  }
}

/** BiRefNet wants ImageNet colours and returns logits, while Longpipe takes plain RGB and gives alpha. */
function normalized({ planes, width, height }: Canvas): Float32Array {
  const adjusted = new Float32Array(planes.length)
  const pixels = width * height
  for (let channel = 0; channel < 3; channel++) {
    const mean = MEAN[channel] ?? 0
    const deviation = DEVIATION[channel] ?? 1
    for (let at = channel * pixels; at < (channel + 1) * pixels; at++) adjusted[at] = ((planes[at] ?? 0) - mean) / deviation
  }
  return adjusted
}

function chip(): string {
  if (process.platform === "win32") return "dml"
  if (process.platform === "linux" && process.arch === "x64") return "webgpu"
  return "cpu"
}

/** Lives for one file, with a CPU retry even if it is only a later frame that the graphics chip refuses. */
export class PersonModels {
  readonly #runtime: Runtime
  readonly #matteFile: string
  readonly #flowFile: string
  readonly #photograph: boolean
  #processor: string
  #matte: Inference | undefined
  #flow: Inference | undefined

  constructor(folder: string, photograph: string | null, cpu: boolean) {
    this.#runtime = runtimeIn(folder)
    this.#matteFile = photograph ?? join(folder, "matte.onnx")
    this.#flowFile = join(folder, "flow.onnx")
    this.#photograph = photograph !== null
    this.#processor = cpu ? "cpu" : chip()
  }

  get size(): { width: number, height: number } {
    return this.#photograph ? PHOTO_CANVAS : CLIP_CANVAS
  }

  matte(canvas: Canvas): Promise<Matte> {
    return this.#onProcessor(async () => {
      const session = this.#matte ??= await open(this.#runtime, this.#matteFile, this.#processor, this.#photograph)
      const length = canvas.width * canvas.height
      const input = this.#photograph ? { input: "input_image", data: normalized(canvas) } : { input: "rgb", data: canvas.planes }
      const alpha = await infer(this.#runtime, session, { ...this.size, ...input }, this.#photograph ? "output_image" : "alpha", length)
      if (this.#photograph) for (let i = 0; i < length; i++) alpha[i] = 1 / (1 + Math.exp(-(alpha[i] ?? 0)))
      return { ...canvas, alpha }
    })
  }

  movement(before: Canvas, now: Canvas): Promise<Flow> {
    return this.#onProcessor(async () => {
      const session = this.#flow ??= await open(this.#runtime, this.#flowFile, this.#processor, false)
      const data = new Float32Array(before.planes.length + now.planes.length)
      data.set(before.planes)
      data.set(now.planes, before.planes.length)
      const offsets = await infer(this.#runtime, session, { ...this.size, input: "frames", data }, "flow", 2 * MOVEMENT.width * MOVEMENT.height)
      return { ...MOVEMENT, offsets }
    })
  }

  async #onProcessor<T>(what: () => Promise<T>): Promise<T> {
    try {
      return await what()
    } catch (error) {
      if (this.#processor === "cpu") throw error
      await this.close()
      this.#processor = "cpu"
      return what()
    }
  }

  async close(): Promise<void> {
    await Promise.allSettled([this.#matte?.release(), this.#flow?.release()])
    this.#matte = undefined
    this.#flow = undefined
  }
}
