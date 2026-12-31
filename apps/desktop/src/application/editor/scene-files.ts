import { MOST_CODE_BYTES, type LinkInput } from "@workbench/contracts"

import type { ReadSceneFile } from "./file-kinds.ts"

/** One text as it will be sent, counted and compared by its actual UTF-8 bytes. */
export interface SceneText {
  readonly sha256: string
  readonly bytes: number
  readonly text: string
}

export type SceneSources = ReadonlyMap<string, SceneText | { readonly local: string, readonly asVoice: boolean }>

export interface SceneFileAccess {
  /** The disk is never joined to the place of a file in the project's folder. */
  read(projectId: string, sha256: string, signal: AbortSignal): Promise<string | undefined>
}

/** The local paths behind names in one scene. No path of the computer ever goes into a message. */
export interface ScenePaths {
  /** The debugger can check a script name without counting a request. */
  has(name: string): boolean
  /** Record an actual request from this opening and find the corresponding local file. */
  request(name: string): string | undefined
}
export type SceneInput = LinkInput<"scenes.open">

/** Every file that a step adds can later be named as an element too. */
export function factsOf({ name, kind, facts }: ReadSceneFile) {
  return {
    kind: kind === "Recording" ? "Clip" as const : kind,
    fileName: name,
    fingerprint: facts.fingerprint,
    sizeBytes: facts.sizeBytes,
    lengthMs: "lengthMs" in facts ? facts.lengthMs : null,
    width: "width" in facts ? facts.width : null,
    height: "height" in facts ? facts.height : null,
    hasSound: "soundTracks" in facts && facts.soundTracks.length > 0,
    isHdr: "isHdr" in facts && facts.isHdr,
    frameRate: "frameRate" in facts ? facts.frameRate : null,
  }
}

/** A refusal whose words name only the project's files and can safely be given to the agent. */
export class FolderRefusal extends Error {}

export function checkSize(path: string, bytes: number): void {
  if (bytes <= MOST_CODE_BYTES) return
  const mb = (bytes / (1024 * 1024)).toFixed(1)
  throw new FolderRefusal("“" + path + "” has " + mb + " MB. Our server takes code of up to 16 MB for a scene. Put data and libraries into files of the scene that stay on this computer: name them in keepHere.")
}

const ROOT = "https://scene.invalid/"
const PAGE = /\.html?$/i
/** Literal paths in attributes, imports, calls and CSS. Computed paths can only be known when the page runs. */
const REFERENCES = /(["'])([^"'\r\n]+)\1|\b(?:src|href)\s*=\s*([^\s>"']+)|\burl\(\s*([^\s"')]+)\s*\)/gi
const BASE = /<base\s+[^>]*?href\s*=\s*["']?([^\s"'>]+)/i

/** Count a shared dependency once per page, including in an import cycle. Unrelated pages never share a limit. */
export function checkPages(sources: SceneSources): void {
  const edges = new Map<string, Set<string>>()
  for (const [path, source] of sources) {
    if (!("text" in source)) continue
    checkSize(path, source.bytes)
    const page = new URL(path.split("/").map(encodeURIComponent).join("/"), ROOT)
    const href = PAGE.test(path) && BASE.exec(source.text)?.[1]
    const base = href && URL.canParse(href, page) ? new URL(href, page) : page
    const children = new Set<string>()
    for (const match of source.text.matchAll(REFERENCES)) {
      const name = match[2] ?? match[3] ?? match[4]
      if (!name || !URL.canParse(name, base)) continue
      const address = new URL(name, base)
      if (!address.href.startsWith(ROOT)) continue
      const place = address.pathname.slice(1)
      // A quoted '%' may be text and not an escaped path at all.
      const child = decodePath(place)
      if (sources.has(child)) children.add(child)
    }
    edges.set(path, children)
  }
  for (const path of edges.keys()) {
    if (!PAGE.test(path)) continue
    const visited = new Set([path])
    let bytes = 0
    for (const name of visited) {
      const source = sources.get(name)
      if (!source || !("text" in source)) continue
      bytes += source.bytes
      checkSize(path, bytes)
      for (const child of edges.get(name) ?? []) visited.add(child)
    }
  }
}

function decodePath(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch (error) {
    if (error instanceof URIError) return value
    throw error
  }
}

/** Bounded concurrent disk and network work. Stop handing out work at the first fault and let the rest release their resources. */
export async function inBatches<T>(items: readonly T[], work: (item: T) => Promise<void>): Promise<void> {
  const atOnce = 4
  const waiting = items.values()
  let failed = false
  const one = async () => {
    while (!failed) {
      const next = waiting.next()
      if (next.done) return
      try {
        await work(next.value)
      } catch (error) {
        failed = true
        throw error
      }
    }
  }
  const done = await Promise.allSettled(Array.from({ length: Math.min(atOnce, items.length) }, one))
  const failure = done.find(result => result.status === "rejected")
  if (failure) throw failure.reason
}
