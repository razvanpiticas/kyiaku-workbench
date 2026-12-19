import { TOOL_LABEL, type Product, type Settings, type Site } from "@workbench/contracts"
import { Ellipsis, SquareTerminal } from "lucide-react"
import { useState } from "react"

import { Menu } from "./menu.tsx"
import { Website } from "./products.tsx"

interface WorkspaceProps {
  readonly products: readonly Product[]
  readonly sites: readonly Site[]
  readonly active: string | undefined
  readonly unsaved: string | undefined
  readonly settings: Settings
  readonly chooseAgent: () => void
}

/** The console stays left and the website right at every width. */
export function Workspace({ products, sites, active, unsaved, settings, chooseAgent }: WorkspaceProps) {
  const { selected, large } = settings
  const [unsavedSize, setUnsavedSize] = useState<string>()
  const enlarge = async () => {
    setUnsavedSize(undefined)
    const result = await window.workbench.enlarge(!large)
    if (!result.ok) setUnsavedSize(result.error.reason)
  }
  const connected = sites.filter(({ access }) => access === "member").length
  return <main className="workspace">
    <section className="left" aria-label="Console">
      <div className="tools">
        <span className="agent"><SquareTerminal />{selected ? TOOL_LABEL[selected.agent] : "No agent"}</span>
        <div className="grow" />
        <Menu name="Console options" icon={<Ellipsis />}>
          <button type="button" onClick={() => void enlarge()}>{large ? "Standard" : "Larger"} terminal text</button>
        </Menu>
      </div>
      <div className="notices">
        {unsavedSize !== undefined && <div className="notice"><p role="alert">{unsavedSize}</p></div>}
      </div>
      <div className="console">
        <h1>Choose an agent</h1>
        <p>No agent is running. Product sites work without one.</p>
        <button type="button" className="outlined" onClick={chooseAgent}>Agents and tools</button>
      </div>
      <div className="status">
        <span>No agent running</span><i />
        <span className="connected">{connected === 1 ? "1 product" : `${connected === 0 ? "No" : connected} products`} connected</span>
      </div>
    </section>
    <Website products={products} sites={sites} active={active} unsaved={unsaved} />
  </main>
}
