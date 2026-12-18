import type { Product, Site } from "@workbench/contracts"
import { SquareTerminal } from "lucide-react"

import { Website } from "./products.tsx"

interface WorkspaceProps {
  readonly products: readonly Product[]
  readonly sites: readonly Site[]
  readonly active: string | undefined
  readonly chooseAgent: () => void
}

/** The console stays left and the website right at every width. */
export function Workspace({ products, sites, active, chooseAgent }: WorkspaceProps) {
  return <main className="workspace">
    <section className="left" aria-label="Console">
      <div className="tools"><span className="agent"><SquareTerminal />No agent</span></div>
      <div className="console">
        <h1>Choose an agent</h1>
        <p>No agent is running. Product sites work without one.</p>
        <button type="button" className="outlined" onClick={chooseAgent}>Agents and tools</button>
      </div>
      <div className="status"><span>No agent running</span></div>
    </section>
    <Website products={products} sites={sites} active={active} />
  </main>
}
