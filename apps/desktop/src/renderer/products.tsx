import type { Product, Site } from "@workbench/contracts"
import { Plus, RotateCw } from "lucide-react"
import { useEffect, useState, type RefObject } from "react"

import mentat from "./marks/mentat.svg"

/** The agent of this workspace was never connected to the product on screen. */
interface ConnectOffer {
  readonly agent: string
  readonly connect: () => void
  readonly decline: () => void
}

interface WebsiteProps {
  readonly products: readonly Product[]
  readonly sites: readonly Site[]
  readonly active: string | undefined
  readonly unsaved: string | undefined
  /** The receipt whose record is being opened. */
  readonly opening: string | undefined
  readonly pane: RefObject<HTMLDivElement | null>
  readonly offer: ConnectOffer | undefined
}

export function Website({ products, sites, active, unsaved, opening, pane, offer }: WebsiteProps) {
  const [choosing, setChoosing] = useState(false)
  const [opened, setOpened] = useState(opening)
  if (opening !== opened) {
    setOpened(opening)
    // The record would open behind the offer to sign in.
    if (opening !== undefined) setChoosing(false)
  }
  const site = sites.find(({ product }) => product === active)
  // A product that refused the account leaves nothing behind but the offer to sign in again.
  const open = products.filter(({ id }) => sites.some(({ product, access }) => product === id && access !== "denied"))
  const closed = products.filter(product => !open.includes(product))
  const denied = sites.filter(({ access }) => access === "denied").map(({ product }) => product)
  const showChoice = choosing || !site
  const select = (product: string) => {
    setChoosing(false)
    void window.workbench.open(product)
  }
  const signIn = (product: string) => {
    setChoosing(false)
    void window.workbench.signIn(product)
  }

  return <section className="right" aria-label="Website">
    <div className="tools">
      <div className="tabs" role="group" aria-label="Products">
        {open.map(({ id, label }) =>
          <button key={id} type="button" title={label} aria-label={label} aria-pressed={!showChoice && id === active} onClick={() => select(id)}>
            <Mark product={id} /><span>{label}</span>
          </button>)}
        {open.length > 0 && closed.length > 0 &&
          <button type="button" className="add" title="Sign in to another product" aria-label="Sign in to another product" aria-pressed={showChoice} onClick={() => setChoosing(true)}>
            <Plus />
          </button>}
      </div>
      <div className="grow" />
      {!showChoice && site.access !== "ended" &&
        <button type="button" title="Reload website" aria-label="Reload website" onClick={() => void window.workbench.reload(site.product)}>
          <RotateCw />
        </button>}
    </div>
    {showChoice
      ? <SignInChoice first={open.length === 0} products={closed} denied={denied} signIn={signIn} />
      : <SitePane site={site} label={open.find(({ id }) => id === site.product)?.label ?? site.product} unsaved={unsaved} pane={pane} offer={offer} />}
  </section>
}

interface SignInChoiceProps {
  /** No product has a tab yet. */
  readonly first: boolean
  readonly products: readonly Product[]
  readonly denied: readonly string[]
  readonly signIn: (product: string) => void
}

function SignInChoice({ first, products, denied, signIn }: SignInChoiceProps) {
  return <div className="choice">
    <h1>{first ? "Sign in to a product to get started." : "Sign in to another product"}</h1>
    <p>Each product keeps its own account. Agents don’t get access from this sign-in.</p>
    <div className="choices">
      {products.map(({ id, label }) => <div key={id}>
        {denied.includes(id) && <p role="status">Access denied. Your account no longer has access to {label}.</p>}
        <button type="button" className="outlined" onClick={() => signIn(id)}><Mark product={id} />Sign in to {label}</button>
      </div>)}
    </div>
  </div>
}

interface SitePaneProps {
  readonly site: Site
  readonly label: string
  readonly unsaved: string | undefined
  readonly pane: RefObject<HTMLDivElement | null>
  readonly offer: ConnectOffer | undefined
}

function SitePane({ site, label, unsaved, pane, offer }: SitePaneProps) {
  if (site.access === "ended") {
    return <div className="choice">
      <h1>Your {label} session ended.</h1>
      <p>Sign in again to continue. Other products keep their own sessions.</p>
      <div className="choices">
        <button type="button" className="outlined" onClick={() => void window.workbench.signIn(site.product)}><Mark product={site.product} />Sign in to {label}</button>
      </div>
    </div>
  }
  // A page that is there already still waits for the product's word about the member.
  const loading = site.load === "loading" || (site.load === "ready" && site.access === "checking")
  return <div className="site">
    <div className="notices">
      {unsaved !== undefined && <div className="notice"><p role="alert">{unsaved}</p></div>}
      {site.refused && <div className="notice">
        <p role="status">{refusalText(site.refused, label)}</p>
        {site.refused.signingIn && site.refused.name !== undefined &&
          <button type="button" className="outlined" onClick={() => void window.workbench.browse(site.product)}>Continue in browser</button>}
      </div>}
      {site.held && <div className="notice">
        <p role="status">Workbench stopped a change on this page, because an agent used it a moment before. If the change was yours, make it again.</p>
        <button type="button" className="outlined" onClick={() => void window.workbench.dismissHeld(site.product)}>Close</button>
      </div>}
      {offer && site.access === "member" && <div className="notice offer">
        <p role="status">{offer.agent} isn’t connected to {label}.</p>
        <div className="ways">
          <button type="button" className="outlined" onClick={offer.connect}>Connect</button>
          <button type="button" onClick={offer.decline}>Not now</button>
        </div>
      </div>}
    </div>
    <SiteSlot pane={pane}>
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

/** Keeps the host's website view exactly over this element, and hides it when the element goes away. */
function SiteSlot({ pane, children }: { pane: RefObject<HTMLDivElement | null>, children: React.ReactNode }) {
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
  return <div className="slot" ref={pane}>{children}</div>
}

function Mark({ product }: { product: string }) {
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
