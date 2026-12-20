import { z } from "zod"

/** Starts the bundled program as the link between an agent and the window that started it. */
export const SESSION_SWITCH = "--session"

/** Holds the secret of one session. Only the agent's copy of the link receives it. */
export const SESSION_VARIABLE = "WORKBENCH_SESSION"

/** Names the file that holds it instead, for an agent that hands its variables to every program. */
export const SESSION_FILE_VARIABLE = "WORKBENCH_SESSION_FILE"

/** The name the agent sees in front of the session's tools. */
export const SESSION_SERVER = "workbench"

export const SESSION_PROTOCOL = 1

/** How a started agent reaches the tools of its own session. */
export interface SessionLink {
  readonly file: string
  /** Holds nothing secret, because other programs can read the arguments of a process. */
  readonly args: readonly string[]
  readonly variable: { readonly name: string, readonly value: string }
  /** Only this member can read it. It is removed when the session ends. */
  readonly folder: string
  /**
   * Hands the secret over in a file, and names that file. It is there only while nobody is connected, so the agent's other
   * programs don't find it, and an agent that starts itself again does.
   */
  secretFile(): Promise<string>
}

/** 32 bytes as lower-case hex. */
const token = z.string().regex(/^[0-9a-f]{64}$/)

/** The three messages before the agent's own ones. Both sides prove that they know the session's secret. */
export const sessionHelloSchema = z.strictObject({ protocol: z.literal(SESSION_PROTOCOL), nonce: token })
export const sessionChallengeSchema = z.strictObject({ nonce: token, proof: token })
export const sessionProofSchema = z.strictObject({ proof: token })
