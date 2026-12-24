import { ROW_STATUS, type Row } from "@workbench/contracts"
import type { Command } from "@workbench/programs"

import type { AgentHost } from "./host.ts"

interface TerminalStep {
  readonly host: AgentHost
  readonly operationId: string
  readonly signal: AbortSignal
  /** What the row shows besides the terminal. */
  readonly row: Row
  readonly report: (row: Row) => void
}

/** Shows a command's terminal beside its row until the command ends. */
export async function runInTerminal({ host, operationId, signal, row, report }: TerminalStep, command: Command): Promise<void> {
  report({ ...row, status: ROW_STATUS.working, terminal: operationId })
  await host.terminal(operationId, command, signal)
  report({ ...row, status: ROW_STATUS.working })
}
