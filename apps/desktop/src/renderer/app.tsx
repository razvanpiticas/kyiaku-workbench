import { FIRST_PROFILE, TAB_KEY } from "@workbench/contracts"
import { Columns2, History, Maximize, Minimize, Settings as SettingsIcon } from "lucide-react"
import { useEffect, useEffectEvent, useState } from "react"

import { AgentChecklist } from "./agent-checklist.tsx"
import { useTabKeys, useWorkbench } from "./bridge.ts"
import { useFinishingSetup } from "./finish-setup.ts"
import { RestartNotice, useRestart } from "./leaving.tsx"
import kyiaku from "./marks/kyiaku.svg"
import { Routines } from "./routines.tsx"
import { useOpening } from "./start.ts"
import { useTabs } from "./tabs.ts"
import { UpdateNotice } from "./updates.tsx"
import { Workspace } from "./workspace.tsx"

type Screen = "workspace" | "routines" | "tools"

export function App() {
  const [screen, setScreen] = useState<Screen>("workspace")
  const [routinesTab, setRoutinesTab] = useState<string>()
  const state = useWorkbench(() => setScreen("workspace"))
  const restarting = useRestart()
  const starting = useOpening(() => setScreen("workspace"))
  const { settings, sessions, activeSession, fullscreen, restartsWanted } = state
  const restart = useEffectEvent(() => restarting.request())
  useEffect(() => {
    if (restartsWanted > 0) restart()
  }, [restartsWanted])
  const finishing = useFinishingSetup(state.rows, state.sites, () => setScreen("routines"))
  const show = (next: Screen) => {
    starting.dismiss()
    finishing.forget()
    setScreen(next)
  }
  const { tabs, hear } = useTabs(sessions, activeSession, () => show("workspace"))
  useTabKeys(key => {
    // Before the first agent there is no console.
    if (settings && settings.setup !== "new" && key !== TAB_KEY.leaveSite) hear(key)
  })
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
  const profile = settings.selected ?? FIRST_PROFILE
  const checklist = <AgentChecklist
    first={first}
    computer={state.computer}
    profile={profile}
    rows={state.rows}
    readyTools={state.ready}
    update={state.update}
    restarting={restarting}
    videoTools={state.videoTools}
    products={state.products}
    sites={state.sites}
    sessions={sessions}
    starting={starting}
    needed={finishing.row}
    leave={() => show("workspace")}
    goToSite={() => setScreen("workspace")}
    goTo={session => {
      show("workspace")
      tabs.select(session)
    }}
  />
  return <div id="workbench" data-text-size={settings.textSize}>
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
      {restarting.effects.length > 0 && <RestartNotice restarting={restarting} />}
    </div>
    {first || screen === "tools" ? checklist : screen === "routines" ? <Routines
      computer={state.computer} event={state.device} routines={state.routines} tab={routinesTab} chooseTab={setRoutinesTab}
      panel={finishing.panel} goToSite={() => show("workspace")}
      finishSetup={(need, panel) => {
        finishing.begin(need, panel)
        setScreen("tools")
      }}
    /> : <Workspace
      products={state.products}
      sites={state.sites}
      active={state.activeSite}
      unsaved={state.unsavedSites}
      settings={settings}
      sessions={sessions}
      activeSession={activeSession}
      news={state.news}
      changes={state.changes}
      questions={state.questions}
      shells={state.shells}
      start={state.start}
      tabs={tabs}
      trace={state.trace}
      starting={starting}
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
