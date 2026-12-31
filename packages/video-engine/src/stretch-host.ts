import { RATE, VALUES_PER_MS } from "./sound-lanes.ts"

/** The 1.3.2 worklet's WASM interface. The engine is already in its own process and drives it with a file's clock. */
interface Module {
  readonly HEAP8: Int8Array
  _setTransposeSemitones(semitones: number, tonality: number): void
  _configure(channels: number, block: number, interval: number, split: boolean): void
  _presetDefault(channels: number, sampleRate: number): void
  _reset(): void
  _seek(samples: number, rate: number): void
  _process(input: number, output: number): void
  _inputLatency(): number
  _outputLatency(): number
}

interface Processor {
  readonly channels: number
  updateBuffers(): void
  readonly wasmModule: Module
  readonly buffersIn: readonly [number, number]
  readonly buffersOut: readonly [number, number]
  readonly bufferLength: number
}

type Worklet = new (options: { numberOfOutputs: number, outputChannelCount: number[] }) => Processor

async function load(): Promise<Processor> {
  const ready = Promise.withResolvers<undefined>()
  const registered: { type?: Worklet } = {}
  class Host {
    readonly port = {
      postMessage: ([what]: [string]) => { if (what === "ready") ready.resolve(undefined) },
    }
  }
  const names = {
    sampleRate: RATE, AudioWorkletProcessor: Host,
    registerProcessor: (_name: string, processor: Worklet) => { registered.type = processor },
  }
  const before = Object.getOwnPropertyDescriptors(globalThis)
  // The library finds these three names when it chooses its host. No product page runs in the engine.
  try {
    Object.assign(globalThis, names)
    await import("signalsmith-stretch")
    if (!registered.type) throw new Error("The time stretcher was not registered.")
    const worklet = new registered.type({ numberOfOutputs: 1, outputChannelCount: [2] })
    await ready.promise
    return worklet
  } finally {
    for (const key of Object.keys(names)) {
      const was = Object.getOwnPropertyDescriptor(before, key)?.value as PropertyDescriptor | undefined
      if (was) Object.defineProperty(globalThis, key, was)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
}

// The default seeks can be more than a tenth of a second apart in the source at ten times speed.
// Use a shorter analysis window and overlapping reads, keeping the longer window for ordinary speech.
const SHORT_WINDOW = 36 * VALUES_PER_MS
const CLOSE_READ = 1.5 * VALUES_PER_MS
const USUAL_READ = 10 * VALUES_PER_MS
let readsClosely = false
let processor: Promise<Processor> | undefined

/** The caller holds one turn until its file is finished. */
export async function beginStretch(closeReads: boolean): Promise<Stretcher> {
  const worklet = await (processor ??= load())
  if (closeReads !== readsClosely) {
    if (closeReads) worklet.wasmModule._configure(worklet.channels, SHORT_WINDOW, CLOSE_READ, false)
    else worklet.wasmModule._presetDefault(worklet.channels, RATE)
    worklet.updateBuffers()
    readsClosely = closeReads
  }
  return new Stretcher(worklet, closeReads ? CLOSE_READ : USUAL_READ)
}

class Stretcher {
  readonly #processor: Processor
  readonly input: number
  readonly latency: number
  readonly block: number

  constructor(processor: Processor, block: number) {
    this.#processor = processor
    this.input = processor.bufferLength
    this.block = block
    this.latency = processor.wasmModule._outputLatency()
    processor.wasmModule._reset()
  }

  /** For every block, seek on the original clock. This keeps fractional speeds from drifting. */
  at(pairs: Float32Array, count: number, speed: number, semitones: number): Float32Array {
    const { wasmModule: module, buffersIn, buffersOut } = this.#processor
    const left = new Float32Array(module.HEAP8.buffer, buffersIn[0], this.input)
    const right = new Float32Array(module.HEAP8.buffer, buffersIn[1], this.input)
    for (let i = 0; i < this.input; i += 1) {
      left[i] = pairs[2 * i] ?? 0
      right[i] = pairs[2 * i + 1] ?? 0
    }
    module._setTransposeSemitones(semitones, 8_000 / RATE)
    module._seek(this.input, speed)
    module._process(0, count)
    const one = new Float32Array(module.HEAP8.buffer, buffersOut[0], count)
    const two = new Float32Array(module.HEAP8.buffer, buffersOut[1], count)
    const output = new Float32Array(count * 2)
    for (let i = 0; i < count; i += 1) {
      output[i * 2] = one[i] ?? 0
      output[i * 2 + 1] = two[i] ?? 0
    }
    return output
  }
}
