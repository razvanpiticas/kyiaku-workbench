import { AGENT, DEFAULT_PROFILE_ID, type Profile } from "@workbench/contracts"
import { Columns2, Settings as SettingsIcon } from "lucide-react"
import { useState } from "react"

import { AgentChecklist } from "./agent-checklist.tsx"
import { useWorkbench } from "./bridge.ts"
import kyiaku from "./marks/kyiaku.svg"
import { Workspace } from "./workspace.tsx"

type Screen = "workspace" | "tools"

/** Shown until the member picks an agent. Nothing is saved or started for it. */
const FIRST_PROFILE: Profile = { agent: AGENT.claudeCode, profileId: DEFAULT_PROFILE_ID }

export function App() {
  const state = useWorkbench()
  const [screen, setScreen] = useState<Screen>("workspace")
  const { settings } = state
  if (!settings) return <div id="workbench" aria-busy="true" />

  const first = settings.setup === "new"
  const profile = settings.selected ?? FIRST_PROFILE
  const checklist = <AgentChecklist
    first={first}
    computer={state.computer}
    profile={profile}
    rows={state.rows}
    leave={() => setScreen("workspace")}
  />
  return <div id="workbench">
    <header className="titlebar">
      <div className="brand"><img alt="" src={kyiaku} /><strong>Workbench</strong></div>
      {!first && <nav aria-label="Workbench">
        <NavButton label="Workspace" icon={<Columns2 />} current={screen === "workspace"} choose={() => setScreen("workspace")} />
        <NavButton label="Settings" icon={<SettingsIcon />} current={screen === "tools"} choose={() => setScreen("tools")} />
      </nav>}
    </header>
    {first || screen === "tools" ? checklist : <Workspace
      products={state.products}
      sites={state.sites}
      active={state.activeSite}
      chooseAgent={() => setScreen("tools")}
    />}
  </div>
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
