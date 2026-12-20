import { FIRST_PROFILE, SETUP_ACTION, type Profile, type Tool } from "@workbench/contracts"
import { Columns2, History, Maximize, Minimize, Settings as SettingsIcon } from "lucide-react"
import { useEffect, useState } from "react"

import { AgentChecklist } from "./agent-checklist.tsx"
import { useWorkbench } from "./bridge.ts"
import { CloseNotice, RestartNotice, useRestart } from "./leaving.tsx"
import kyiaku from "./marks/kyiaku.svg"
import { Routines } from "./routines.tsx"
import { useStarting } from "./start.ts"
import { UpdateNotice } from "./updates.tsx"
import { Workspace } from "./workspace.tsx"

type Screen = "workspace" | "routines" | "tools"

export function App() {
  const state = useWorkbench()
  const [screen, setScreen] = useState<Screen>("workspace")
  const restarting = useRestart()
  const starting = useStarting(() => setScreen("workspace"))
  /** The product that the member just asked to connect from Workspace. */
  const [connecting, setConnecting] = useState<Tool>()
  /** What the member doesn't want to connect now, until Workbench starts again. */
  const [declined, setDeclined] = useState<readonly string[]>([])
  const show = (next: Screen) => {
    starting.dismiss()
    setConnecting(undefined)
    setScreen(next)
  }
  const { settings, session, fullscreen } = state
  const drawn = settings !== undefined
  // An effect runs only after the whole page was drawn without an error.
  useEffect(() => {
    if (drawn) void window.workbench.drawn()
  }, [drawn])
  useEffect(() => {
    if (!fullscreen) return
    // An open menu or review takes the key first. The host listens for it while a website has the keyboard.
    const leave = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) void window.workbench.fullscreen(false)
    }
    document.addEventListener("keydown", leave)
    return () => document.removeEventListener("keydown", leave)
  }, [fullscreen])
  if (!settings) return <div id="workbench" aria-busy="true" />

  const first = settings.setup === "new"
  const onWorkspace = !first && screen === "workspace"
  const profile = settings.selected ?? FIRST_PROFILE
  // Settings shows the selected agent, which may be another one than the session's.
  const connect = async (owner: Profile, product: Tool) => {
    const selected = owner.agent === settings.selected?.agent || (await window.workbench.select(owner)).ok
    // This step goes ahead of the checks that Settings starts, and they leave it alone.
    if (selected) void window.workbench.setup({ profile: owner, tool: product, action: SETUP_ACTION.connect, operationId: crypto.randomUUID() })
    show("tools")
    setConnecting(product)
  }
  const checklist = <AgentChecklist
    first={first}
    connecting={connecting}
    computer={state.computer}
    profile={profile}
    rows={state.rows}
    readyTools={state.ready}
    update={state.update}
    restarting={restarting}
    sites={state.sites}
    session={session}
    starting={starting}
    leave={() => show("workspace")}
  />
  return <div id="workbench" className={settings.large ? "larger" : undefined}>
    <header className="titlebar">
      <div className="brand"><img alt="" src={kyiaku} /><strong>Workbench</strong></div>
      {!first && <nav aria-label="Workbench">
        <NavButton label="Workspace" icon={<Columns2 />} current={screen === "workspace"} choose={() => show("workspace")} />
        <NavButton label="Routines" icon={<History />} current={screen === "routines"} choose={() => show("routines")} />
        <NavButton label="Settings" icon={<SettingsIcon />} current={screen === "tools"} choose={() => show("tools")} />
      </nav>}
      <div className="grow" />
      <UpdateNotice event={state.update} restarting={restarting} />
      <FullscreenButton on={fullscreen} />
    </header>
    <div className="messages">
      {state.approval?.state === "waiting" && !onWorkspace && <div className="notice" role="alert">
        <p>An agent asks to delete a record and waits for your answer.</p>
        <button type="button" className="outlined" onClick={() => show("workspace")}>Go to Workspace</button>
      </div>}
      {state.closing ? <CloseNotice decision={state.closing} /> : restarting.effects.length > 0 && <RestartNotice restarting={restarting} />}
    </div>
    {first || screen === "tools" ? checklist : screen === "routines" ? <Routines computer={state.computer} event={state.device} /> : <Workspace
      products={state.products}
      sites={state.sites}
      active={state.activeSite}
      unsaved={state.unsavedSites}
      settings={settings}
      session={session}
      receipts={state.receipts}
      latest={state.latest}
      trace={state.trace}
      starting={starting}
      approval={state.approval}
      missing={state.missing.filter(({ profile: { agent }, product }) => !declined.includes(`${agent}/${product}`))}
      connect={(owner, product) => void connect(owner, product)}
      decline={({ agent }, product) => setDeclined([...declined, `${agent}/${product}`])}
      openTools={() => show("tools")}
    />}
  </div>
}

function FullscreenButton({ on }: { on: boolean }) {
  const label = on ? "Exit full screen" : "Full screen"
  return <button type="button" className="full" title={label} aria-label={label} onClick={() => void window.workbench.fullscreen(!on)}>
    {on ? <Minimize /> : <Maximize />}
  </button>
}

interface NavButtonProps {
  readonly label: string
  readonly icon: React.ReactNode
  readonly current: boolean
  readonly choose: () => void
}

function NavButton({ label, icon, current, choose }: NavButtonProps) {
  return <button type="button" title={label} aria-label={label} aria-current={current ? "page" : undefined} onClick={choose}>
    {icon}<span>{label}</span>
  </button>
}
