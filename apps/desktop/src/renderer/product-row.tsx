import { ROW_STATUS, type Site } from "@workbench/contracts"

interface ProductRowProps {
  readonly label: string
  readonly site: Site | undefined
  /** Goes to Workspace, where the product's tab is. */
  readonly goToSite: () => void
}

/** Says who is signed in on a product's own site. Workbench has no other sign-in to it, so the way on is its tab. */
export function ProductRow({ label, site, goToSite }: ProductRowProps) {
  if (!site) return null
  const { product, access, account } = site
  const isSignedIn = access === "member" && account !== undefined
  const go = () => {
    void (isSignedIn ? window.workbench.open(product) : window.workbench.signIn(product))
    goToSite()
  }
  return <li className="row" data-product={product} data-status={isSignedIn ? ROW_STATUS.ready : ROW_STATUS.disconnected}>
    <strong>{label}</strong>
    <span className="detail">{isSignedIn && account}</span>
    <span className="state">{stateText(access, isSignedIn)}</span>
    <span className="action"><button type="button" className="outlined" aria-label={`${isSignedIn ? "Open" : "Sign in to"} ${label}`} onClick={go}>{isSignedIn ? "Open" : "Sign in"}</button></span>
  </li>
}

function stateText(access: Site["access"], isSignedIn: boolean): string {
  if (isSignedIn) return "Signed in"
  switch (access) {
    case "checking": return "Checking…"
    case "denied": return "Access denied"
    case "member":
    case "signedOut": return "Signed out"
  }
}
