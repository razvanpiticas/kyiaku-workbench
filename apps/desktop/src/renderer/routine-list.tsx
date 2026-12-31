import type { Agent, RoutineNeed, RoutineRow as Row, RoutinesEvent } from "@workbench/contracts"
import { ChevronRight } from "lucide-react"
import { Fragment, useRef, useState, type KeyboardEvent, type ReactNode } from "react"
import { flushSync } from "react-dom"

import { refreshRoutines } from "./bridge.ts"
import type { OpenPanel } from "./finish-setup.ts"
import { Mark } from "./products.tsx"
import { hasFailed, isRunning, markOf, needsPerson, projectsOf, tabWords, type ProductRoutines, type ProjectRoutines } from "./routine-groups.ts"
import { RoutineRow } from "./routine-row.tsx"
import { lastWords, stateWords } from "./routine-words.ts"

/** More than these would push the tabs out of view. */
const NEWS = 4

interface RoutineNewsProps {
  readonly products: readonly ProductRoutines[]
  /** Leads to the routine on its product's tab. */
  readonly goTo: (product: string, row: string) => void
}

/** What waits for the member and what runs, of every product, so that no tab has to be opened to find it. */
export function RoutineNews({ products, goTo }: RoutineNewsProps) {
  const [isWhole, setWhole] = useState(false)
  const list = useRef<HTMLUListElement>(null)
  /** The button goes, so the keyboard goes on at the first line that it brought. */
  const showAll = () => {
    flushSync(() => setWhole(true))
    list.current?.querySelectorAll("button")[NEWS]?.focus()
  }
  const all = products.flatMap(({ source, rows }) => rows.map(row => ({ source, row })))
  const news = [...all.filter(({ row }) => needsPerson(row)), ...all.filter(({ row }) => !needsPerson(row) && isRunning(row))]
  if (news.length === 0) return null
  const shown = isWhole || news.length <= NEWS + 1 ? news : news.slice(0, NEWS)
  return <section className="news" aria-label="Right now">
    <ul ref={list}>{shown.map(({ source: { product, label, routinesPer }, row }) => <li key={row.id}>
      <button type="button" onClick={() => goTo(product, row.id)}>
        <strong>{row.name}</strong>
        <span className="where">{row.project ? `${label}, ${routinesPer} ${row.project.name}` : label}</span>
        <Standing row={row} />
        <ChevronRight />
      </button>
    </li>)}</ul>
    {shown.length < news.length && <button type="button" className="link" onClick={showAll}>Show {news.length - shown.length} more</button>}
  </section>
}

/** One that failed is on again for its next time, so what counts here is how it ended. */
function Standing({ row }: { row: Row }) {
  const isFailed = hasFailed(row) && markOf(row) !== "you"
  return <span className="state" data-mark={isFailed ? "you" : markOf(row)}>{isFailed && row.last ? lastWords(row.last) : stateWords(row.state)}</span>
}

interface RoutineTabsProps extends Pick<ProductPanelProps, "finishSetup" | "goToSite"> {
  readonly event: RoutinesEvent
  readonly products: readonly ProductRoutines[]
  /** The product on screen. */
  readonly active: string | undefined
  readonly choose: (product: string) => void
  /** The panel that the member left to finish setup. */
  readonly panel: OpenPanel | undefined
  /** Background routines are on. Unknown until the helper was looked at. */
  readonly enabled: boolean | undefined
}

/** A tab for each product, with its routines under their projects. */
export function RoutineTabs({ event: { unsaved }, products, active, choose, panel, enabled, finishSetup, goToSite }: RoutineTabsProps) {
  const [opened, setOpened] = useState(panel?.routine)
  const strip = useRef<HTMLDivElement>(null)
  const move = (event: KeyboardEvent) => {
    const at = products.findIndex(({ source }) => source.product === active)
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: products.length - 1 }[event.key]
    const next = to === undefined ? undefined : products.at(to % products.length)
    if (!next) return
    event.preventDefault()
    choose(next.source.product)
    strip.current?.querySelector<HTMLButtonElement>(`#${tabOf(next.source.product)}`)?.focus()
  }
  return <>
    {unsaved && <div className="problem unread" role="alert">
      <p>Workbench couldn’t write to its folder, so nothing starts while this window is closed. Check the free disk space.</p>
      <button type="button" className="outlined" onClick={refreshRoutines}>Retry</button>
    </div>}
    <div className="product-tabs" role="tablist" aria-label="Products" ref={strip} onKeyDown={move}>
      {products.map(({ source, rows }) => {
        const { product, label } = source
        const { mark, words } = tabWords({ source, rows })
        return <button
          key={product} type="button" role="tab" id={tabOf(product)} aria-controls={panelOf(product)}
          aria-selected={product === active} tabIndex={product === active ? 0 : -1} onClick={() => choose(product)}
          className={source.problem?.recovery === "signIn" ? "out" : undefined}
        >
          <strong><Mark product={product} />{label}</strong>
          <span className="state" data-mark={mark}><span>{words.map((part, index) => <Fragment key={part}>{index > 0 && " · "}<span>{part}</span></Fragment>)}</span></span>
        </button>
      })}
    </div>
    {/* Every tab stays drawn, so what a routine was asked and what went wrong is still there when the member comes back. */}
    {products.map(product => <ProductPanel
      key={product.source.product} {...product} isShown={product.source.product === active} opened={opened} open={setOpened} goToSite={goToSite}
      agentOf={row => panel?.routine === row ? panel.agent : undefined} standing={`${enabled} ${product.source.problem?.recovery}`} finishSetup={finishSetup}
    />)}
  </>
}

interface ProductPanelProps extends ProductRoutines {
  readonly isShown: boolean
  /** The row whose panel is open. One at a time. */
  readonly opened: string | undefined
  readonly open: (row: string | undefined) => void
  /** Goes to the products' sites. */
  readonly goToSite: () => void
  /** The agent that the row's panel had before. */
  readonly agentOf: (row: string) => Agent | undefined
  readonly standing: string
  readonly finishSetup: (need: RoutineNeed, panel: OpenPanel | undefined) => void
}

/** One product's routines. Those that were read before stay while it doesn't answer. */
function ProductPanel({ source, rows, isShown, opened, open, goToSite, agentOf, standing, finishSetup }: ProductPanelProps) {
  const { product, label, routinesPer, reading, problem } = source
  const signIn = () => {
    void window.workbench.signIn(product)
    goToSite()
  }
  return <div role="tabpanel" id={panelOf(product)} aria-labelledby={tabOf(product)} hidden={!isShown}>
    {problem && <div className="problem unread" role={problem.recovery === "signIn" ? undefined : "alert"}>
      <p>{problem.reason}</p>
      {problem.recovery === "signIn" && <button type="button" className="outlined" aria-label={`Sign in to ${label}`} onClick={signIn}>Sign in</button>}
      {problem.recovery === "retry" && <button type="button" className="outlined" aria-disabled={reading} onClick={() => !reading && refreshRoutines()}>Retry</button>}
    </div>}
    {projectsOf(rows).map(group => <ProjectGroup key={group.project?.id ?? ""} {...group} source={source}>
      {group.rows.map(row => <RoutineRow
        key={row.id} row={row} isOpen={opened === row.id} open={isOpen => open(isOpen ? row.id : undefined)} goToSite={goToSite} signIn={signIn}
        agent={agentOf(row.id)} standing={standing} finishSetup={(need, agent) => finishSetup(need, agent && { routine: row.id, agent })}
      />)}
    </ProjectGroup>)}
    {rows.length === 0 && !problem && <p className="none">{reading ? "Checking…" : `No routines yet. Each ${routinesPer} in ${label} brings its own.`}</p>}
  </div>
}

interface ProjectGroupProps extends ProjectRoutines {
  readonly source: ProductRoutines["source"]
  readonly children: ReactNode
}

/** A project may have the name of a product, so the line under it says whose project it is. */
function ProjectGroup({ project, rows, source: { product, label, routinesPer }, children }: ProjectGroupProps) {
  const heading = `project-${product}-${project?.id ?? "none"}`
  return <div className="project" role="group" aria-labelledby={`${heading} ${heading}-kind`} data-off={rows.every(({ state }) => state.kind === "off")}>
    <header>
      <h3 id={heading}>{project?.name ?? "General"}</h3>
      <p id={`${heading}-kind`}>{project ? `${label} ${routinesPer}` : `Not for one ${routinesPer}`}</p>
    </header>
    <ul>{children}</ul>
  </div>
}

const tabOf = (product: string) => `routines-tab-${product}`
const panelOf = (product: string) => `routines-${product}`
