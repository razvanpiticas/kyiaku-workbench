import { DEVICE_ACTION, type Agent, type Device, type DeviceAction, type DeviceEvent, type RoutineNeed, type RoutineRow as Row, type RoutinesEvent, type RoutineSource } from "@workbench/contracts"
import { useEffect, useRef, useState } from "react"

import type { OpenPanel } from "./finish-setup.ts"
import { Review } from "./review.tsx"
import { RoutineRow } from "./routine-row.tsx"
import { moment } from "./routine-words.ts"

interface RoutinesProps {
  readonly computer: string
  readonly event: DeviceEvent | undefined
  readonly routines: RoutinesEvent | undefined
  /** The panel that the member left to finish setup. It opens again. */
  readonly panel: OpenPanel | undefined
  /** Goes to the row in Settings that the routine needs. */
  readonly finishSetup: (need: RoutineNeed, panel: OpenPanel | undefined) => void
  /** Goes to the products' sites. */
  readonly goToSite: () => void
}

/** How often the products are asked while the page is on screen. */
const REFRESH_MS = 30_000

const FAILED: Readonly<Record<DeviceAction, string>> = {
  [DEVICE_ACTION.status]: "Couldn’t check background routines.",
  [DEVICE_ACTION.enable]: "Couldn’t start background routines.",
  [DEVICE_ACTION.stop]: "Couldn’t stop background routines.",
}

const WORKING: Readonly<Record<DeviceAction, string>> = {
  [DEVICE_ACTION.status]: "Checking…",
  [DEVICE_ACTION.enable]: "Starting…",
  [DEVICE_ACTION.stop]: "Stopping…",
}

/** Turns the helper on this computer on and off, and chooses which of the products' routines run here. */
export function Routines({ computer, event, routines, panel, finishSetup, goToSite }: RoutinesProps) {
  const [consenting, setConsenting] = useState(false)
  const change = useRef<HTMLButtonElement>(null)
  useEffect(() => ask(DEVICE_ACTION.status), [])
  // Turning the helper on or off changes what the rows say.
  const enabled = event?.device?.enabled
  useEffect(() => {
    refresh()
    const timer = setInterval(() => { if (document.visibilityState === "visible") refresh() }, REFRESH_MS)
    return () => clearInterval(timer)
  }, [enabled])
  const device = event?.device
  const closeConsent = () => {
    setConsenting(false)
    change.current?.focus()
  }
  const enable = () => {
    closeConsent()
    ask(DEVICE_ACTION.enable)
  }

  return <main className="setup">
    <div className="sheet">
      <h1>Background routines</h1>
      <p className="computer">This computer <b>{computer}</b></p>
      <section className="helper" aria-label="Helper on this computer" aria-busy={event?.working ?? true}>
        {device && <Status device={device} />}
        {event && device ? <Change event={event} device={device} button={change} enable={() => setConsenting(true)} /> : !event?.failure && <p>{WORKING.status}</p>}
        {device?.enabled && <Kept count={routines?.rows.filter(({ isTicked }) => isTicked).length ?? 0} />}
        {event && !event.working && <Problem event={event} />}
        {consenting && <BackgroundConsent enable={enable} close={closeConsent} />}
      </section>
      <section aria-labelledby="routines">
        <h2 id="routines">Routines</h2>
        <p className="about">Tick a routine and this computer runs it at its times, also while this window is closed. The computer has to be on and signed in.</p>
        {routines && <RoutineList event={routines} enabled={enabled} panel={panel} finishSetup={finishSetup} goToSite={goToSite} />}
      </section>
      <p className="spoken" role="status">{event && spoken(event)}</p>
    </div>
  </main>
}

function Status({ device }: { device: Device }) {
  return <dl>
    <div><dt>Status</dt><dd className="state" data-on={device.enabled}>{device.enabled ? "Enabled" : "Disabled"}</dd></div>
    <div><dt>Helper</dt><dd className="state" data-on={device.available}>{availability(device)}</dd></div>
    <div><dt>Last check-in</dt><dd>{device.lastSeenUtc === undefined ? "Never" : <time dateTime={device.lastSeenUtc}>{moment(device.lastSeenUtc)}</time>}</dd></div>
  </dl>
}

interface ChangeProps {
  readonly event: DeviceEvent
  readonly device: Device
  readonly button: React.RefObject<HTMLButtonElement | null>
  readonly enable: () => void
}

/** One button whatever the state, so it keeps the keyboard focus while the helper starts or stops. */
function Change({ event, device, button, enable }: ChangeProps) {
  const next = nextChange(device)
  const busy = event.working && event.action !== DEVICE_ACTION.status
  const retry = event.failure !== undefined && event.action === next
  const change = () => {
    if (busy) return
    if (next === DEVICE_ACTION.enable && !retry) enable()
    else ask(next)
  }
  const label = retry ? "Retry" : next === DEVICE_ACTION.stop ? "Stop" : "Enable"
  return <button type="button" className="outlined" ref={button} aria-disabled={busy} onClick={change}>{busy ? WORKING[event.action] : label}</button>
}

/** A helper that still runs can be stopped even after its startup entry is gone. */
function nextChange({ enabled, available }: Device): DeviceAction {
  return enabled || available ? DEVICE_ACTION.stop : DEVICE_ACTION.enable
}

/** Names what went wrong, and offers Retry unless the button above already does. A helper that should be there and isn't can be started again without asking anew. */
function Problem({ event: { action, device, failure } }: { event: DeviceEvent }) {
  const gone = device?.enabled && !device.available
  if (!failure && !gone) return null
  const retry = failure ? action : DEVICE_ACTION.enable
  const covered = device !== undefined && retry === nextChange(device)
  return <div className="problem" role="alert">
    <p><b>{FAILED[retry]}</b> {failure ? failure.reason : "The helper isn’t running."}</p>
    {!covered && <button type="button" className="outlined" onClick={() => ask(retry)}>Retry</button>}
  </div>
}

/** The one question the member answers before anything starts at login. */
export function BackgroundConsent({ enable, close }: { enable: () => void, close: () => void }) {
  return <Review id="background-consent" question="Start at login and stay available after Workbench closes?" close={close}>
    <p>New routines stay off. Nothing runs until you choose it.</p>
    <div className="choices">
      <button type="button" className="outlined" onClick={close}>Cancel</button>
      <button type="button" className="primary" onClick={enable}>Enable</button>
    </div>
  </Review>
}

/** What stopping the helper means for the routines here. */
function Kept({ count }: { count: number }) {
  if (count === 0) return null
  return <p className="kept">{count === 1
    ? "Stop keeps 1 routine on this computer from starting. It starts again once you enable this."
    : `Stop keeps ${count} routines on this computer from starting. They start again once you enable this.`}</p>
}

interface RoutineListProps extends Pick<RoutinesProps, "panel" | "finishSetup" | "goToSite"> {
  readonly event: RoutinesEvent
  /** Background routines are on. Unknown until the helper was looked at. */
  readonly enabled: boolean | undefined
}

/** The routines under their products. A product without any is left out, unless it has something to say. */
function RoutineList({ event: { sources, rows, unsaved }, enabled, panel, finishSetup, goToSite }: RoutineListProps) {
  const [opened, setOpened] = useState(panel?.routine)
  const isEmpty = rows.length === 0 && sources.every(({ reading, problem }) => !reading && !problem)
  return <>
    {isEmpty && <p className="none">No routines yet. Projects in Mentat and Fuseki and channels in Benevox bring their own.</p>}
    {byProduct(sources).map(source => {
      const own = rows.filter(row => sources.some(({ id, product }) => id === row.source && product === source.product))
      return (own.length > 0 || source.problem !== undefined || source.reading) && <SourceRoutines
        key={source.product} source={source} rows={own} opened={opened} open={setOpened} goToSite={goToSite}
        agentOf={row => panel?.routine === row ? panel.agent : undefined} standing={`${enabled} ${source.problem?.recovery}`}
        finishSetup={(need, routine, agent) => finishSetup(need, agent && { routine, agent })}
      />
    })}
    {unsaved && <div className="problem unread" role="alert">
      <p>Workbench couldn’t write to its folder, so nothing starts while this window is closed. Check the free disk space.</p>
      <button type="button" className="outlined" onClick={refresh}>Retry</button>
    </div>}
  </>
}

/** One entry for each product, however many of its services have routines. The first that has something to say speaks for it. */
function byProduct(sources: readonly RoutineSource[]): RoutineSource[] {
  return [...Map.groupBy(sources, ({ product }) => product).values()].flatMap(own => own.find(({ problem }) => problem) ?? own.find(({ reading }) => reading) ?? own.slice(0, 1))
}

interface SourceRoutinesProps {
  readonly source: RoutineSource
  readonly rows: readonly Row[]
  /** The row whose panel is open. One at a time. */
  readonly opened: string | undefined
  readonly open: (row: string | undefined) => void
  readonly goToSite: () => void
  /** The agent that the row's panel had before. */
  readonly agentOf: (row: string) => Agent | undefined
  readonly standing: string
  readonly finishSetup: (need: RoutineNeed, row: string, agent: Agent | undefined) => void
}

/** One product's routines. Those that were read before stay while it doesn't answer. */
function SourceRoutines({ source: { product, label, reading, problem }, rows, opened, open, goToSite, agentOf, standing, finishSetup }: SourceRoutinesProps) {
  const heading = `routines-${product}`
  const signIn = () => {
    void window.workbench.signIn(product)
    goToSite()
  }
  return <div className="source" role="group" aria-labelledby={heading}>
    <h3 id={heading}>{label}</h3>
    {problem && <div className="problem unread" role={problem.recovery === "signIn" ? undefined : "alert"}>
      <p>{problem.reason}</p>
      {problem.recovery === "signIn" && <button type="button" className="outlined" aria-label={`Sign in to ${label}`} onClick={signIn}>Sign in</button>}
      {problem.recovery === "retry" && <button type="button" className="outlined" aria-disabled={reading} onClick={() => !reading && refresh()}>Retry</button>}
    </div>}
    {rows.length > 0 && <ul>{rows.map(row => <RoutineRow
      key={row.id} row={row} isOpen={opened === row.id} open={isOpen => open(isOpen ? row.id : undefined)} goToSite={goToSite} signIn={signIn}
      agent={agentOf(row.id)} standing={standing} finishSetup={(need, agent) => finishSetup(need, row.id, agent)}
    />)}</ul>}
    {reading && rows.length === 0 && !problem && <p className="none">{WORKING.status}</p>}
  </div>
}

function availability({ available }: Device): string {
  return available ? "Available" : "Unavailable"
}

function spoken({ action, working, device, failure }: DeviceEvent): string {
  if (action === DEVICE_ACTION.status) return ""
  if (working) return WORKING[action]
  if (failure) return FAILED[action]
  return device ? `${device.enabled ? "Enabled" : "Disabled"} · ${availability(device)}` : ""
}

function ask(action: DeviceAction): void {
  void window.workbench.helper(action)
}

function refresh(): void {
  void window.workbench.routines({ action: "refresh" })
}
