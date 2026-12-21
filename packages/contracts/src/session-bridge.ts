import { z } from "zod"

import { AGENT, agentSchema, type Agent } from "./setup.ts"

/** Starts the bundled program as the link between an agent and the window that started it. */
export const SESSION_SWITCH = "--session"

/**
 * On Windows a small program of its own is that link instead, in the folder of the launcher. It takes the same arguments
 * and speaks the same conversation, in about a sixth of the memory.
 */
export const WINDOWS_LINK = "session-link.exe"

/** Starts the bundled program to ask the window about an agent that somebody typed in a tab. Windows has a launcher for that. */
export const JOIN_SWITCH = "--join"

/** What the member types to start an agent. */
export const AGENT_COMMAND: Readonly<Record<Agent, string>> = { [AGENT.claudeCode]: "claude", [AGENT.codex]: "codex" }

/** Names the address where a tab of the console hears of an agent that was typed in it. It opens nothing by itself. */
export const TAB_VARIABLE = "WORKBENCH_TAB"

/**
 * Holds the key of that address. Any program of the member can list the pipes of Windows and find the address, but only
 * the tab's own shell and what it starts have the key. The agent and everything it starts don't.
 */
export const TAB_KEY_VARIABLE = "WORKBENCH_TAB_KEY"

/** Names the file that holds it instead, for an agent that hands its variables to every program. */
export const SESSION_FILE_VARIABLE = "WORKBENCH_SESSION_FILE"

/** Workbench's own tool server in every session. Each product has another one beside it, under the product's id. */
export const SESSION_SERVER = "workbench"

export const SESSION_PROTOCOL = 1

/** The way to one tool server of a session. Each has a secret of its own, which opens no other. */
export interface SessionDoor {
  /** `SESSION_SERVER` or the id of a product. */
  readonly server: string
  /** Holds nothing secret, because other programs can read the arguments of a process. */
  readonly args: readonly string[]
  /** Brings the secret to the link. Only the agent's copy of the link receives it. */
  readonly variable: { readonly name: string, readonly value: string }
  /**
   * Hands the secret over in a file, and names that file. It is there only while nobody is connected, so the agent's other
   * programs don't find it, and an agent that starts itself again does.
   */
  secretFile(): Promise<string>
}

/** How a started agent reaches the tools of its own session. */
export interface SessionLink {
  readonly file: string
  /** Only this member can read it. It is removed when the session ends. */
  readonly folder: string
  readonly doors: readonly SessionDoor[]
}

/** An agent's command as somebody typed it in a tab. */
export const typedAgentSchema = z.strictObject({
  agent: agentSchema,
  /** The process that the agent takes the place of, or that waits for it. */
  pid: z.int().positive(),
  folder: z.string().min(1),
  args: z.array(z.string()),
  /** The same arguments as Windows handed them over, so that they reach the agent unchanged. */
  line: z.string().optional(),
  env: z.record(z.string(), z.string()),
})
export type TypedAgent = z.infer<typeof typedAgentSchema>

/** What to start in its place. */
export const agentStartSchema = z.strictObject({
  /** Missing when the agent isn't installed. */
  file: z.string().min(1).optional(),
  /** One line on Windows, as a program there gets its arguments. */
  args: z.union([z.array(z.string()), z.string()]),
  /** Variables to set for the agent, or to take away. */
  env: z.record(z.string(), z.string().nullable()),
  /** What the member should read first. */
  notice: z.string().min(1).optional(),
})
export type AgentStart = z.infer<typeof agentStartSchema>

/** 32 bytes as lower-case hex. */
const token = z.string().regex(/^[0-9a-f]{64}$/)

/** The three messages before the agent's own ones. Both sides prove that they know the session's secret. */
export const sessionHelloSchema = z.strictObject({ protocol: z.literal(SESSION_PROTOCOL), nonce: token })
export const sessionChallengeSchema = z.strictObject({ nonce: token, proof: token })
export const sessionProofSchema = z.strictObject({ proof: token })
