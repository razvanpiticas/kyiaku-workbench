import { DEVICE_ACTION, type Device, type DeviceAction, type DeviceEvent, type Failure, type Routine } from "@workbench/contracts"
import { useEffect, useRef, useState } from "react"

import { failureText, isAccessDenied } from "./failure.ts"
import { Review } from "./review.tsx"

interface RoutinesProps {
  readonly computer: string
  readonly event: DeviceEvent | undefined
}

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

const TIME = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" })

/** Turns the helper on this computer on and off. Routines are chosen in their product, so the list only shows them. */
export function Routines({ computer, event }: RoutinesProps) {
  const [consenting, setConsenting] = useState(false)
  const change = useRef<HTMLButtonElement>(null)
  useEffect(() => ask(DEVICE_ACTION.status), [])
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
        {event && !event.working && <Problem event={event} />}
        {consenting && <BackgroundConsent enable={enable} close={closeConsent} />}
      </section>
      <section aria-labelledby="routines">
        <h2 id="routines">Routines on this computer</h2>
        {event && device && <RoutineList routines={device.routines} reading={event.reading} unread={event.unread} />}
      </section>
      <p className="spoken" role="status">{event && spoken(event)}</p>
    </div>
  </main>
}

function Status({ device }: { device: Device }) {
  return <dl>
    <div><dt>Status</dt><dd className="state" data-on={device.enabled}>{device.enabled ? "Enabled" : "Disabled"}</dd></div>
    <div><dt>Helper</dt><dd className="state" data-on={device.available}>{availability(device)}</dd></div>
    <div><dt>Last check-in</dt><dd>{device.lastSeenUtc === undefined ? "Never" : <LocalTime utc={device.lastSeenUtc} />}</dd></div>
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

interface RoutineListProps {
  readonly routines: readonly Routine[]
  readonly reading: boolean
  readonly unread: readonly Failure[]
}

/** A product that failed is named beside the others' rows. One the agent was never connected to is no failure. */
function RoutineList({ routines, reading, unread }: RoutineListProps) {
  const failed = unread.filter(failure => failure.recovery !== "connect" || isAccessDenied(failure))
  const unconnected = unread.filter(failure => !failed.includes(failure))
  return <>
    {routines.length > 0 && <ul>{routines.map(routine => <RoutineRow key={routine.id} routine={routine} />)}</ul>}
    {reading && <p className="none">{WORKING.status}</p>}
    {!reading && routines.length === 0 && failed.length === 0 && <p className="none">No routines available</p>}
    {failed.length > 0 && <div className="problem unread" role="alert">
      <div>{failed.map(failure => <p key={failure.reason}>{failureText(failure)}</p>)}</div>
      {failed.some(({ recovery }) => recovery === "retry") && <button type="button" className="outlined" aria-disabled={reading} onClick={() => !reading && ask(DEVICE_ACTION.status)}>Retry</button>}
    </div>}
    {!reading && unconnected.map(({ reason }) => <p className="none" key={reason}>{reason}</p>)}
  </>
}

function RoutineRow({ routine }: { routine: Routine }) {
  return <li className="row routine">
    <strong>{routine.label}</strong>
    <span className="detail">{routine.nextUtc !== undefined && <>Next <LocalTime utc={routine.nextUtc} /></>}</span>
    <span className="state" data-on={routine.selected}>{routine.selected ? "On" : "Off"}</span>
  </li>
}

function LocalTime({ utc }: { utc: string }) {
  return <time dateTime={utc}>{TIME.format(new Date(utc))}</time>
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
