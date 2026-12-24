import {
  HELPER_COMMAND, HELPER_SWITCH, helperIdentitySchema, ROW_STATUS, SETUP_ACTION, TOOL,
  type Device, type HelperIdentity, type Result, type Row, type SetupAction, type SetupRequest,
} from "@workbench/contracts"
import { run } from "@workbench/programs"

import type { Presence } from "../application/presence.ts"
import type { SetupTool } from "../application/setup.ts"

interface HelperLocation {
  readonly file: string
  /** Arguments that come before the switch when the program isn't packaged. */
  readonly args: readonly string[]
  readonly version: string
  readonly cwd: string
}

/** The helper as one row of the checklist. It is ready once it is turned on and answers. */
export class HelperTool implements SetupTool {
  readonly tool = TOOL.routines
  readonly supported: readonly SetupAction[] = [SETUP_ACTION.probe, SETUP_ACTION.enable, SETUP_ACTION.test, SETUP_ACTION.cancel]
  readonly #location: HelperLocation
  readonly #presence: Presence

  constructor(location: HelperLocation, presence: Presence) {
    this.#location = location
    this.#presence = presence
  }

  async run(request: SetupRequest, signal: AbortSignal): Promise<Result<Row>> {
    switch (request.action) {
      case SETUP_ACTION.probe:
      case SETUP_ACTION.test:
        return await this.#mismatch(signal) ?? this.#row(await this.#presence.refresh())
      case SETUP_ACTION.enable:
        return this.#row(await this.#presence.enable(signal))
      default:
        throw new Error(`The helper was asked to ${request.action}`)
    }
  }

  /** For a Cancel that arrives when the start is already over. */
  async takeBack(): Promise<Result<Row>> {
    return this.#row(await this.#presence.takeBack())
  }

  #row(device: Result<Device>): Result<Row> {
    if (!device.ok) return device
    const { enabled, available } = device.value
    return {
      ok: true,
      value: {
        tool: this.tool,
        status: enabled && available ? ROW_STATUS.ready : ROW_STATUS.installed,
        version: this.#location.version,
        prerequisites: [],
      },
    }
  }

  /** Starts the bundled helper once and compares what it says about itself. */
  async #mismatch(signal: AbortSignal): Promise<Result<Row> | undefined> {
    const { file, args, version, cwd } = this.#location
    const { stdout } = await run({ file, args: [...args, HELPER_SWITCH, HELPER_COMMAND.identity], env: process.env, cwd }, signal)
    if (readIdentity(stdout)?.version !== version) {
      return { ok: false, error: { code: "invalid", reason: "The bundled helper doesn't match this version.", recovery: "retry" } }
    }
    return undefined
  }
}

/** The helper prints one line of JSON. Chromium may add its own lines. */
export function readIdentity(output: string): HelperIdentity | undefined {
  const line = output.split(/\r?\n/).find(candidate => candidate.startsWith("{"))
  return line === undefined ? undefined : helperIdentitySchema.safeParse(JSON.parse(line)).data
}
