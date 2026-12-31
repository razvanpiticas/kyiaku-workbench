import type { FileUse, GetSceneFilesInput } from "@workbench/contracts"

import type { SoundFile } from "./file-kinds.ts"
import type { LocalFiles, UsedFile } from "./local-files.ts"

export interface ProjectFile {
  readonly id: string
  readonly fileName: string
  readonly fingerprint: string
  readonly kind: "Camera" | "Picture" | "Clip" | "Sound" | "Font" | "Model" | "Library" | "Data"
  readonly lengthMs: number | null
}

export interface ProjectAssets {
  /** Old versions of Studio have neither a folder nor scenes. */
  readonly folder?: Readonly<Record<string, { readonly code: string } | { readonly fileId: string, readonly isVoice?: boolean | undefined }>>
  readonly files?: readonly ProjectFile[]
}

interface ProjectRecording {
  readonly id: string
  readonly fileName: string
  readonly fingerprint: string
  /** It is the intro or the outro of a look: the page brings its file to this computer, and nobody writes its words down. */
  readonly isOfLook: boolean
}

/** A project as its product answers it for the member. */
export interface MemberProject extends ProjectAssets {
  readonly name: string
  readonly recordings: readonly ProjectRecording[]
  /** The recordings that are in its film, with the sound whose words are written down. */
  readonly used: readonly { readonly id: string, readonly spokenTrack: number, readonly language: string, readonly hasSound: boolean, readonly isClock?: boolean }[]
  /** Whether nothing is left in the video. */
  readonly isEmpty: boolean
}

/** The member's own projects, asked for with the member's own sign-in. */
export interface MemberProjects {
  /**
   * Whether the organisation has an active plan or trial. Nothing comes back while the member isn't signed in. It rejects when
   * nobody answers: an unanswered question is no yes.
   */
  mayWrite(signal: AbortSignal): Promise<boolean | undefined>
  /** Nothing comes back for a project that the member doesn't have. */
  read(projectId: string, signal: AbortSignal): Promise<MemberProject | undefined>
}

export interface GotFolder {
  readonly files: string[]
  readonly missing: string[]
  readonly refused: { readonly path: string, readonly why: string }[]
}

export interface TakeFolder {
  get(input: GetSceneFilesInput, project: ProjectAssets, signal: AbortSignal): Promise<GotFolder>
}

export interface NamedVideoFile {
  readonly file: string
  readonly name: string
  readonly kind: ProjectFile["kind"] | "Music" | "ShortSound" | "Voice"
  readonly lengthMs: number | null
  readonly fileId?: string
}

const NAMED_USES: readonly FileUse[] = ["PictureOrClip", "Music", "ShortSound", "Camera", "Voice", "SceneFile"]
const MOST_RECENT = 200

function named({ file, use }: UsedFile): NamedVideoFile {
  const { fingerprint, fileName } = file
  const lengthMs = "lengthMs" in file ? file.lengthMs : null
  const kind = use === "Music" || use === "ShortSound" || use === "Camera" || use === "Voice" ? use : file.kind === "Video" ? "Clip" : file.kind
  return { file: fingerprint, name: fileName, kind, lengthMs }
}

/** The project's files first, even those added by an agent. The same file in another project appears once. */
export async function videoFiles(project: ProjectAssets, files: Pick<LocalFiles, "here" | "usedFor">): Promise<NamedVideoFile[]> {
  const known = project.files ?? []
  const voices = new Set(Object.values(project.folder ?? {}).flatMap(item => "fileId" in item && item.isVoice ? [item.fileId] : []))
  const here = await files.here(known.map(file => file.fingerprint))
  const result = new Map<string, NamedVideoFile>()
  for (const { id, fileName, fingerprint, kind, lengthMs } of known) {
    if (here[fingerprint]?.isMissing === false) result.set(fingerprint, { file: fingerprint, fileId: id, name: fileName, kind: voices.has(id) ? "Voice" : kind, lengthMs })
  }
  for (const used of await files.usedFor(NAMED_USES, MOST_RECENT)) {
    if (!result.has(used.file.fingerprint)) result.set(used.file.fingerprint, named(used))
  }
  return [...result.values()]
}

export function identified(project: ProjectAssets, file: string): ProjectFile | undefined {
  return project.files?.find(item => item.id === file || item.fingerprint === file)
}

export async function spokenFile(project: ProjectAssets, file: string, files: Pick<LocalFiles, "here" | "open">): Promise<{ id: string, sound: SoundFile } | undefined> {
  const found = identified(project, file)
  if (found?.kind !== "Sound") return undefined
  const place = (await files.here([found.fingerprint]))[found.fingerprint]
  if (!place || place.isMissing) return undefined
  const sound = await files.open(place.id)
  return sound?.kind === "Sound" && sound.facts.soundTracks.length ? { id: found.id, sound } : undefined
}
