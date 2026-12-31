import { TAB_KEY, type Product, type Site } from "@workbench/contracts"
import { RotateCw } from "lucide-react"
import { useEffect, useRef, type RefObject } from "react"

import { useTabKeys } from "./bridge.ts"
import mentat from "./marks/mentat.svg"

interface WebsiteProps {
  readonly products: readonly Product[]
  readonly sites: readonly Site[]
  readonly active: string | undefined
  readonly unsaved: string | undefined
  readonly pane: RefObject<HTMLDivElement | null>
}

export function Website({ products, sites, active, unsaved, pane }: WebsiteProps) {
  const site = sites.find(({ product }) => product === active)
  const isMember = (id: string) => sites.some(({ product, access }) => product === id && access === "member")
  const tabs = useRef<HTMLDivElement>(null)
  // The page covers its slot, so the keyboard that comes back from it goes to the product's tab.
  useTabKeys(key => {
    if (key === TAB_KEY.leaveSite) tabs.current?.querySelector<HTMLButtonElement>("[aria-pressed=true]")?.focus()
  })
  return <section className="right" aria-label="Website">
    <div className="tools">
      <div className="tabs" role="group" aria-label="Products" ref={tabs}>
        {products.map(({ id, label }) =>
          <button
            key={id}
            type="button"
            className={isMember(id) ? undefined : "out"}
            title={isMember(id) ? label : `Not signed in to ${label}`}
            aria-label={label}
            aria-pressed={id === active}
            onClick={() => void window.workbench.open(id)}
          >
            <Mark product={id} /><span>{label}</span>
          </button>)}
      </div>
      <div className="grow" />
      {site && <button type="button" title="Reload website" aria-label="Reload website" onClick={() => void window.workbench.reload(site.product)}>
        <RotateCw />
      </button>}
    </div>
    {site && <SitePane site={site} label={products.find(({ id }) => id === site.product)?.label ?? site.product} unsaved={unsaved} pane={pane} />}
  </section>
}

interface SitePaneProps {
  readonly site: Site
  readonly label: string
  readonly unsaved: string | undefined
  readonly pane: RefObject<HTMLDivElement | null>
}

function SitePane({ site, label, unsaved, pane }: SitePaneProps) {
  // A page that is there already still waits for the product's word about the member.
  const loading = site.load === "loading" || (site.load === "ready" && site.access === "checking")
  return <div className="site">
    <div className="notices">
      {unsaved !== undefined && <div className="notice"><p role="alert">{unsaved}</p></div>}
      {site.access === "denied" && <div className="notice"><p role="status">Access denied. This account doesn’t belong to an organisation in {label}.</p></div>}
      {site.refused && <div className="notice">
        <p role="status">{refusalText(site.refused, label)}</p>
        {site.refused.signingIn && site.refused.name !== undefined &&
          <button type="button" className="outlined" onClick={() => void window.workbench.browse(site.product)}>Continue in browser</button>}
      </div>}
      {site.held && <div className="notice">
        <p role="status">Workbench stopped a change on this page, because an agent used it a moment before. If the change was yours, make it again.</p>
        <button type="button" className="outlined" onClick={() => void window.workbench.dismissHeld(site.product)}>Close</button>
      </div>}
    </div>
    <SiteSlot pane={pane} product={site.product} label={label} hasPage={site.load === "ready"}>
      {loading && <p role="status">Loading {label}…</p>}
      {site.load === "failed" && !site.refused && <div role="alert">
        <h1>Couldn’t load {label}</h1>
        <p>{site.status === undefined ? "The connection was interrupted." : `${label} answered with error ${site.status}.`} Try loading the page again.</p>
        <div className="ways">
          <button type="button" className="outlined" onClick={() => void window.workbench.reload(site.product)}>Reload</button>
          {site.away && <button type="button" className="outlined" onClick={() => void window.workbench.home(site.product)}>Go to home page</button>}
        </div>
      </div>}
    </SiteSlot>
  </div>
}

function refusalText({ name, signingIn }: NonNullable<Site["refused"]>, label: string): string {
  if (name === undefined) return "That link can’t open here."
  if (signingIn) {
    return `${name} can’t open here. Sign in with your email and password, or continue in your browser. This tab stays signed out then.`
  }
  return `${name} isn’t part of ${label}, so it can’t open here.`
}

interface SiteSlotProps {
  readonly pane: RefObject<HTMLDivElement | null>
  readonly product: string
  readonly label: string
  readonly hasPage: boolean
  readonly children: React.ReactNode
}

/**
 * Keeps the host's website view exactly over this element, and hides it when the element goes away. It is the stop of
 * the keyboard after the site's tabs, and arriving there hands the keyboard to the page. F6 in the page gives it back.
 */
function SiteSlot({ pane, product, label, hasPage, children }: SiteSlotProps) {
  useEffect(() => {
    const element = pane.current
    if (!element) return
    const place = () => {
      const { left, top, right, bottom } = element.getBoundingClientRect()
      const [x, y] = [Math.round(left), Math.round(top)]
      const [width, height] = [Math.round(right) - x, Math.round(bottom) - y]
      void window.workbench.place(width > 0 && height > 0 ? { x, y, width, height } : null)
    }
    const observer = new ResizeObserver(place)
    observer.observe(element)
    window.addEventListener("resize", place)
    return () => {
      observer.disconnect()
      window.removeEventListener("resize", place)
      void window.workbench.place(null)
    }
  }, [pane])
  return <div
    className="slot"
    ref={pane}
    {...hasPage && {
      role: "group",
      "aria-label": `${label} page`,
      "aria-description": "F6 in the page comes back to its tab.",
      tabIndex: 0,
      onFocus: (event: React.FocusEvent) => { if (event.target === event.currentTarget) void window.workbench.enterSite(product) },
    }}
  >{children}</div>
}

/** The product's own sign, beside its name. */
export function Mark({ product }: { product: string }) {
  switch (product) {
    case "mentat":
      return <img alt="" src={mentat} />
    case "fuseki":
      return <svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor" className="fuseki"><path d="M3 3h18l-3.5 4H3zm0 7h12l-3.5 4H3zm0 7h6l-3.5 4H3z" /></svg>
    case "benevox":
      return <svg viewBox="0 0 24 24" aria-hidden="true" className="benevox"><path stroke="currentColor" strokeWidth="2.4" d="M2 9v6m5-10v14m5-17v20m5-16v12m5-9v6" /></svg>
    default:
      return null
  }
}
