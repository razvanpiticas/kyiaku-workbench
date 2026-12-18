import { run } from "@workbench/agents"
import {
  HELPER_COMMAND, HELPER_SWITCH, helperIdentitySchema, ROW_STATUS, SETUP_ACTION, TOOL,
  type Result, type Row, type SetupAction, type SetupRequest,
} from "@workbench/contracts"

import type { SetupTool } from "../application/setup.ts"

interface HelperLocation {
  readonly file: string
  /** Arguments that come before the switch when the program isn't packaged. */
  readonly args: readonly string[]
  readonly version: string
  readonly cwd: string
}

/** Checks that the helper shipped with this version starts and matches it. */
export class HelperTool implements SetupTool {
  readonly tool = TOOL.routines
  readonly supported: readonly SetupAction[] = [SETUP_ACTION.probe, SETUP_ACTION.cancel]
  readonly #location: HelperLocation

  constructor(location: HelperLocation) {
    this.#location = location
  }

  async run(request: SetupRequest, signal: AbortSignal): Promise<Result<Row>> {
    if (request.action !== SETUP_ACTION.probe) throw new Error(`The helper was asked to ${request.action}`)
    const { file, args, version, cwd } = this.#location
    const { stdout } = await run({ file, args: [...args, HELPER_SWITCH, HELPER_COMMAND.identity], env: process.env, cwd }, signal)
    const identity = helperIdentitySchema.safeParse(parse(stdout))
    if (!identity.success || identity.data.version !== version) {
      return { ok: false, error: { code: "invalid", reason: "The bundled helper doesn't match this version.", recovery: "retry" } }
    }
    return { ok: true, value: { tool: this.tool, status: ROW_STATUS.installed, version, prerequisites: [] } }
  }
}

/** The helper prints one line of JSON. Chromium may add its own lines. */
function parse(output: string): unknown {
  const line = output.split(/\r?\n/).find(candidate => candidate.startsWith("{"))
  return line === undefined ? undefined : JSON.parse(line)
}
