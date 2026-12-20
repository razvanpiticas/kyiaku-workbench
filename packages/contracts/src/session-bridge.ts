import { z } from "zod"

/** Starts the bundled program as the link between an agent and the window that started it. */
export const SESSION_SWITCH = "--session"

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

/** 32 bytes as lower-case hex. */
const token = z.string().regex(/^[0-9a-f]{64}$/)

/** The three messages before the agent's own ones. Both sides prove that they know the session's secret. */
export const sessionHelloSchema = z.strictObject({ protocol: z.literal(SESSION_PROTOCOL), nonce: token })
export const sessionChallengeSchema = z.strictObject({ nonce: token, proof: token })
export const sessionProofSchema = z.strictObject({ proof: token })
