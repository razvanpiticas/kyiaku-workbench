/** Only narrow a canonical pnpm 9 lockfile. Unknown syntax keeps the ordinary whole-checkout selection. */
export const ENGINE_MANIFEST = "packages/video-engine/package.json"
export const LOCK = "pnpm-lock.yaml"

interface Block {
  name: string
  text: string
}

function blocks(text: string): Block[] | undefined {
  const found: Block[] = []
  for (const entry of text.trimEnd().split(/\n(?= {2}[^ ])/)) {
    if (!entry.trim()) continue
    const name = /^ {2}'?((?:@[\w.-]+\/)?[\w./+-]+)(?:@[^:'\n ]+)?'?: *(?:\{\})? *$/m.exec(entry)?.[1]
    if (!name || !entry.startsWith("  ") || /\n[^ ]/.test(entry)) return
    found.push({ name, text: entry.trimEnd() })
  }
  return found
}

/** Include all versions of a name in the graph. A name shared with another package is enough to keep it out of the exception. */
function dependencies(text: string): string[] {
  const keys = [...text.matchAll(/^ {6}'?([@\w./+-]+)'?:/gm)]
  const aliases = [...text.matchAll(/: (?:npm:)?((?:@[\w.-]+\/)?[\w.-]+)@/g)]
  return [...keys, ...aliases].map(match => match[1] ?? "")
}

function outsideEngine(text: string): string | undefined {
  const normal = text.replaceAll("\r\n", "\n").trim()
  if (!normal.startsWith("lockfileVersion: '9.0'\n") || /\n(?:overrides|patchedDependencies|catalogs):/.test(normal)) return
  const parts = normal.split(/\n(?:importers|packages|snapshots):\n+/)
  if (parts.length !== 4) return
  const [settings, roots, installed, resolved] = parts
  const importers = blocks(roots ?? "")
  const packages = blocks(installed ?? "")
  const snapshots = blocks(resolved ?? "")
  const engine = importers?.find(item => item.name === "packages/video-engine")
  if (!importers || !packages || !snapshots || !engine) return
  const others = importers.filter(item => item !== engine)
  const follows = new Map<string, Set<string>>()
  for (const entry of [...packages, ...snapshots]) {
    const names = follows.get(entry.name) ?? new Set<string>()
    for (const child of dependencies(entry.text)) names.add(child)
    follows.set(entry.name, names)
  }
  const reached = (roots: Block[]) => {
    const names = new Set(roots.flatMap(item => dependencies(item.text)))
    for (const name of names) for (const child of follows.get(name) ?? []) names.add(child)
    return names
  }
  const fromEngine = reached([engine])
  const elsewhere = reached(others)
  const keep = ({ name }: Block) => !fromEngine.has(name) || elsewhere.has(name)
  return JSON.stringify([settings, others, packages.filter(keep), snapshots.filter(keep)])
}

export function onlyEngineChanged(before: string | undefined, after: string | undefined): boolean {
  if (!before || !after) return false
  const old = outsideEngine(before)
  return old !== undefined && old === outsideEngine(after)
}
