import {
  DEVICE_ACTION, HELPER_PROTOCOL, HELPER_REQUEST,
  type Device, type DeviceAction, type DeviceEvent, type Failure, type HelperRequest, type HelperStatus, type Result, type Routine, type Settings,
} from "@workbench/contracts"

import { isAvailable, type Contact } from "../domain/presence.ts"

/** The one entry that starts the helper when the member signs in to this computer. */
export interface LoginRegistration {
  isRegistered(): Promise<boolean>
  /** Adds the entry, or replaces it. */
  register(): Promise<void>
  /** Runs what the entry runs at sign-in. */
  start(): Promise<void>
  remove(): Promise<void>
}

export type HelperAnswer = { readonly contact: "answered", readonly status: HelperStatus } | { readonly contact: Exclude<Contact, "answered"> }

/** The private line to this member's helper. */
export interface HelperLink {
  /** Creates the secret both sides share, unless there is one. */
  open(deviceId: string): Promise<void>
  ask(request: HelperRequest, signal: AbortSignal): Promise<HelperAnswer>
  lastCheckIn(): Promise<Date | undefined>
  /** Ends any helper that is left and keeps the secret for the next one. */
  end(): Promise<void>
  /** Ends any helper that is left, even one that was only starting, then forgets the secret. */
  close(): Promise<void>
}

/** A product's routines and the member's choices for this computer. It can only read them, and ends in its own time. */
export interface RoutineSource {
  read(signal: AbortSignal): Promise<Result<readonly Routine[]>>
}

/** Where the member's consent is kept. */
interface ConsentStore {
  readonly current: Settings
  allowBackground(enabled: boolean, lastSeenUtc?: string): Promise<Result<Settings>>
}

interface PresenceDependencies {
  readonly name: string
  readonly version: string
  readonly consent: ConsentStore
  readonly registration: LoginRegistration
  readonly link: HelperLink
  readonly routines: readonly RoutineSource[]
  readonly now: () => Date
  readonly publish: (event: DeviceEvent) => void
  readonly failed: (action: DeviceAction, error: unknown) => void
}

interface Enabling {
  readonly controller: AbortController
  readonly outcome: Promise<Result<Device>>
}

type Step = (signal: AbortSignal) => Promise<Device>

export const CONTACT_INTERVAL_MS = 30_000
export const START_TIMEOUT_MS = 20_000
const START_POLL_MS = 200

const CANCELLED: Failure = { code: "cancelled", reason: "Cancelled", recovery: "retry" }

/** What the member reads when a step failed for a reason that isn't theirs to know in detail. */
const FAILED: Readonly<Record<DeviceAction, string>> = {
  [DEVICE_ACTION.status]: "Workbench couldn’t check this computer.",
  [DEVICE_ACTION.enable]: "The helper couldn’t be added to this computer’s startup.",
  [DEVICE_ACTION.stop]: "The helper is still running or still in this computer’s startup.",
}

/** Turns the background helper on and off and knows whether it is there. It never dispatches work. */
export class Presence {
  readonly #deps: PresenceDependencies
  readonly #leaving = new AbortController()
  #event: DeviceEvent = { type: "device", action: DEVICE_ACTION.status, working: true, reading: false, unread: [] }
  #routines: readonly Routine[] = []
  /** Number of the latest question about routines. An answer to an older one no longer counts. */
  #asked = 0
  #reading: Promise<void> = Promise.resolve()
  #queue: Promise<unknown> = Promise.resolve()
  #enabling: Enabling | undefined
  /** Whether the last start turned on a helper that was off. */
  #turnedOn = false

  constructor(deps: PresenceDependencies) {
    this.#deps = deps
  }

  get state(): DeviceEvent {
    return this.#event
  }

  run(action: DeviceAction): Promise<Result<Device>> {
    switch (action) {
      case DEVICE_ACTION.status:
        this.#reading = this.#readRoutines().catch((error: unknown) => this.#deps.failed(action, error))
        return this.#next(action, this.#leaving.signal, signal => this.#read(signal))
      case DEVICE_ACTION.enable: return this.enable()
      case DEVICE_ACTION.stop: return this.stop()
    }
  }

  /** Looks at the helper alone. The member didn't ask, so why their last change failed stays where they read it. */
  refresh(): Promise<Result<Device>> {
    return this.#next(DEVICE_ACTION.status, this.#leaving.signal, signal => this.#read(signal), true)
  }

  /** Brings back the helper the member turned on, if it ended or comes from another version than this window. */
  async restore(): Promise<Result<Device>> {
    const found = await this.refresh()
    if (!found.ok || !found.value.enabled) return found
    const { available, version } = found.value
    return available && version === this.#deps.version ? found : this.enable()
  }

  /** Repeating it joins the running one, and whoever asked can cancel it. */
  async enable(cancelled?: AbortSignal): Promise<Result<Device>> {
    const enabling = this.#enabling ?? this.#startEnabling()
    const cancel = () => enabling.controller.abort()
    if (cancelled?.aborted) cancel()
    cancelled?.addEventListener("abort", cancel, { once: true })
    try {
      return await enabling.outcome
    } finally {
      cancelled?.removeEventListener("abort", cancel)
    }
  }

  /** For a Cancel that arrives when the start is already over. It ends like one that came in time. */
  takeBack(): Promise<Result<Device>> {
    return this.#next(DEVICE_ACTION.enable, new AbortController().signal, async signal => {
      if (!this.#turnedOn) return this.#read(signal)
      await this.#turnOff(signal)
      throw new PresenceFailure(CANCELLED)
    })
  }

  /** Leaving waits for a stop instead of cutting it short. */
  stop(): Promise<Result<Device>> {
    return this.#next(DEVICE_ACTION.stop, new AbortController().signal, async signal => {
      await this.#turnOff(signal)
      return this.#read(signal)
    })
  }

  /** Keeps the last check-in current while the window is open. */
  watch(): void {
    const timer = setInterval(() => {
      if (this.#deps.consent.current.enabled) this.#contactAgain()
    }, CONTACT_INTERVAL_MS)
    this.#leaving.signal.addEventListener("abort", () => clearInterval(timer), { once: true })
  }

  /** Takes back a half-finished start before Workbench leaves. A helper that is on stays on. */
  async dispose(): Promise<void> {
    this.#leaving.abort()
    this.#enabling?.controller.abort()
    await Promise.all([this.#queue, this.#reading])
  }

  #startEnabling(): Enabling {
    const controller = new AbortController()
    const outcome = this.#next(DEVICE_ACTION.enable, controller.signal, signal => this.#turnOn(signal))
      .finally(() => { this.#enabling = undefined })
    this.#enabling = { controller, outcome }
    return this.#enabling
  }

  /** One step at a time, so a stop never overtakes the start before it. */
  #next(action: DeviceAction, signal: AbortSignal, step: Step, unasked = false): Promise<Result<Device>> {
    const result = this.#queue.then(() => this.#attempt(action, signal, step, unasked))
    this.#queue = result
    return result
  }

  async #attempt(action: DeviceAction, signal: AbortSignal, step: Step, unasked: boolean): Promise<Result<Device>> {
    const { action: last, failure: unsolved } = this.#event
    const kept = unasked && unsolved && last !== DEVICE_ACTION.status ? { action: last, failure: unsolved, working: false } : {}
    this.#publish({ ...this.#event, failure: undefined, action, working: true, ...kept })
    try {
      signal.throwIfAborted()
      const device = await step(signal)
      this.#publish({ ...this.#event, action, working: false, device, ...kept })
      return { ok: true, value: device }
    } catch (error) {
      const failure = this.#explain(action, signal, error)
      const actual = await this.#read(this.#leaving.signal).catch(() => undefined)
      this.#publish({ ...this.#event, ...(actual && { device: actual }), action, working: false, failure, ...kept })
      return { ok: false, error: failure }
    }
  }

  #explain(action: DeviceAction, signal: AbortSignal, error: unknown): Failure {
    if (signal.aborted) return CANCELLED
    if (error instanceof PresenceFailure) return error.failure
    this.#deps.failed(action, error)
    return { code: "uncertain", reason: FAILED[action], recovery: "retry" }
  }

  /** Consent is saved last, once the entry exists and the helper it started has answered. A Cancel counts until the very end. */
  async #turnOn(signal: AbortSignal): Promise<Device> {
    const { consent, registration, link } = this.#deps
    const before = consent.current.enabled && await registration.isRegistered()
    try {
      await link.open(consent.current.deviceId)
      signal.throwIfAborted()
      await registration.register()
      const running = await link.ask(HELPER_REQUEST.status, signal)
      const other = running.contact === "answered" && running.status.version !== this.#deps.version
      if (other) await link.end()
      if (other || running.contact !== "answered") await registration.start()
      await this.#untilAnswered(signal)
      save(await consent.allowBackground(true))
      const device = await this.#read(signal)
      signal.throwIfAborted()
      this.#turnedOn = !before
      return device
    } catch (error) {
      // A helper that was on before keeps its entry: the member never turned it off.
      if (!before) await this.#turnOff(AbortSignal.timeout(START_TIMEOUT_MS))
      throw error
    }
  }

  /** The startup entry goes first, so nothing brings the helper back while it ends. */
  async #turnOff(signal: AbortSignal): Promise<void> {
    const { consent, registration, link } = this.#deps
    this.#turnedOn = false
    await registration.remove()
    const answer = await link.ask(HELPER_REQUEST.stop, signal)
    const lastSeen = await this.#lastSeen(answer)
    await link.close()
    if (consent.current.enabled) save(await consent.allowBackground(false, lastSeen?.toISOString()))
  }

  async #untilAnswered(signal: AbortSignal): Promise<void> {
    const until = Date.now() + START_TIMEOUT_MS
    for (;;) {
      const answer = await this.#deps.link.ask(HELPER_REQUEST.status, signal)
      signal.throwIfAborted()
      if (answer.contact === "answered") {
        if (answer.status.version === this.#deps.version) return
        throw new PresenceFailure({ code: "invalid", reason: "Another version of the helper was running.", recovery: "retry" })
      }
      if (Date.now() > until) throw new PresenceFailure({ code: "timeout", reason: "The helper didn’t answer.", recovery: "retry" })
      await new Promise(resolve => setTimeout(resolve, START_POLL_MS))
    }
  }

  async #read(signal: AbortSignal): Promise<Device> {
    const { consent, registration, name } = this.#deps
    const [registered, contact] = await Promise.all([registration.isRegistered(), this.#contact(signal)])
    return {
      id: consent.current.deviceId, name, protocol: HELPER_PROTOCOL, ...contact,
      enabled: registered && consent.current.enabled,
      routines: [...this.#routines],
    }
  }

  async #contact(signal: AbortSignal): Promise<Pick<Device, "version" | "available" | "lastSeenUtc">> {
    const answer = await this.#deps.link.ask(HELPER_REQUEST.status, signal)
    const lastSeen = await this.#lastSeen(answer)
    return {
      version: answer.contact === "answered" ? answer.status.version : this.#deps.version,
      available: isAvailable(answer.contact, lastSeen, this.#deps.now()),
      ...(lastSeen && { lastSeenUtc: lastSeen.toISOString() }),
    }
  }

  /** The helper's own word first, then what it left on disk, then what was kept when it was turned off. */
  async #lastSeen(answer: HelperAnswer): Promise<Date | undefined> {
    if (answer.contact === "answered") return new Date(answer.status.lastSeenUtc)
    const kept = this.#deps.consent.current.lastSeenUtc
    return await this.#deps.link.lastCheckIn() ?? (kept === undefined ? undefined : new Date(kept))
  }

  /** Asks every product at once and apart from the helper, so a slow product delays nothing else. */
  async #readRoutines(): Promise<void> {
    const asked = ++this.#asked
    this.#publish({ ...this.#event, reading: true })
    const lists = await Promise.all(this.#deps.routines.map(source => source.read(this.#leaving.signal)))
    if (asked !== this.#asked) return
    this.#routines = lists.flatMap(list => list.ok ? list.value : [])
    this.#publish({ ...this.#event, reading: false, unread: lists.flatMap(list => list.ok ? [] : list.error) })
  }

  #contactAgain(): void {
    this.#queue = this.#queue.then(async () => {
      const { device } = this.#event
      if (!device || this.#leaving.signal.aborted) return
      this.#publish({ ...this.#event, device: { ...device, ...await this.#contact(this.#leaving.signal) } })
    }).catch((error: unknown) => this.#deps.failed(DEVICE_ACTION.status, error))
  }

  /** The list is always the latest one, whichever step read the rest. */
  #publish(event: DeviceEvent): void {
    const { device } = event
    this.#event = { ...event, ...(device && { device: { ...device, routines: [...this.#routines] } }) }
    this.#deps.publish(this.#event)
  }
}

/** A failure whose cause the member can act on. */
class PresenceFailure extends Error {
  readonly failure: Failure

  constructor(failure: Failure) {
    super(failure.reason)
    this.failure = failure
  }
}

function save(saved: Result<Settings>): void {
  if (!saved.ok) throw new PresenceFailure(saved.error)
}
