import { HELPER_COMMAND, HELPER_PROTOCOL, type HelperIdentity } from "@workbench/contracts"

interface HelperStart {
  readonly command: string | undefined
  readonly version: string
  readonly write: (line: string) => Promise<void>
}

/** Answers one command and ends. It opens no window, socket or job. */
export async function runHelper({ command, version, write }: HelperStart): Promise<void> {
  if (command !== HELPER_COMMAND.identity) throw new Error(`Unknown helper command: ${command ?? "none"}`)
  const identity: HelperIdentity = { protocol: HELPER_PROTOCOL, version }
  await write(`${JSON.stringify(identity)}\n`)
}
