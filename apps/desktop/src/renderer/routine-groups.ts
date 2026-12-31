import type { RoutineRow, RoutinesEvent, RoutineSource } from "@workbench/contracts"

/** The tabs in the order that the owner named. A product that isn't in it comes after them. */
const TAB_ORDER: readonly string[] = ["mentat", "benevox", "fuseki"]

/** One product with its routines. */
export interface ProductRoutines {
  /** Of several services the first that has something to say speaks for the product. */
  readonly source: RoutineSource
  readonly rows: readonly RoutineRow[]
}

/** The routines of one project or channel. Without one they work on all of them, or on none. */
export interface ProjectRoutines {
  readonly project: RoutineRow["project"]
  readonly rows: readonly RoutineRow[]
}

/** What a dot shows. The words beside it say the same. */
export type Mark = "you" | "running" | "on" | undefined

/** Every product that can have routines, however many of its services have them. */
export function productsOf({ sources, rows }: RoutinesEvent): ProductRoutines[] {
  return [...Map.groupBy(sources, ({ product }) => product).values()].flatMap(own => {
    const source = own.find(({ problem }) => problem) ?? own.find(({ reading }) => reading) ?? own[0]
    return source ? [{ source, rows: rows.filter(row => own.some(({ id }) => id === row.source)) }] : []
  }).toSorted((one, other) => placeOf(one.source.product) - placeOf(other.source.product))
}

/** By the project itself, because two may have the same name. Those without one come last. */
export function projectsOf(rows: readonly RoutineRow[]): ProjectRoutines[] {
  const groups = [...Map.groupBy(rows, ({ project }) => project?.id).values()].map(own => ({ project: own[0]?.project, rows: own }))
  return [...groups.filter(({ project }) => project), ...groups.filter(({ project }) => !project)]
}

/** It goes no further without a person: it asked something, missed its time for want of a sign-in, or failed here the last time. */
export function needsPerson(row: RoutineRow): boolean {
  return markOf(row) === "you" || hasFailed(row)
}

/** Its last run here failed. One that is off, or runs again already, keeps nobody waiting. */
export function hasFailed({ state, isTicked, last }: RoutineRow): boolean {
  return isTicked && last?.outcome === "Failed" && !isRunning({ state })
}

/** An agent works on it, on whichever computer. */
export function isRunning({ state }: Pick<RoutineRow, "state">): boolean {
  switch (state.kind) {
    case "running":
    case "runningElsewhere":
    case "inSession":
    case "heldElsewhere": return true
    default: return false
  }
}

export function markOf({ state }: Pick<RoutineRow, "state">): Mark {
  if (state.kind === "question" || state.kind === "signedOut") return "you"
  if (isRunning({ state })) return "running"
  return state.kind === "on" ? "on" : undefined
}

/** What a product's tab says under its name, so that nobody has to open it to find out. */
export function tabWords({ source: { reading, problem }, rows }: ProductRoutines): { readonly mark: Mark, readonly words: readonly string[] } {
  const needing = rows.filter(needsPerson).length
  const running = rows.filter(isRunning).length
  const ticked = rows.filter(({ isTicked }) => isTicked)
  const paused = ticked.filter(({ state }) => state.kind === "paused").length
  const here = ticked.length - paused
  const news = [
    ...needing > 0 ? [`${needing} ${needing === 1 ? "needs" : "need"} you`] : [],
    ...running > 0 ? [`${running} running`] : [],
    ...problem ? [problem.recovery === "signIn" ? "Signed out" : "Couldn’t load"] : [],
  ]
  const quiet = () => {
    if (rows.length === 0) return reading ? "Checking…" : "None yet"
    if (here > 0) return `${here} on here`
    return paused > 0 ? `${paused} paused` : "None on here"
  }
  return {
    mark: needing > 0 || problem && ticked.length > 0 ? "you" : running > 0 ? "running" : here > 0 && !problem ? "on" : undefined,
    words: news.length > 0 ? news : [quiet()],
  }
}

function placeOf(product: string): number {
  const place = TAB_ORDER.indexOf(product)
  return place < 0 ? TAB_ORDER.length : place
}
