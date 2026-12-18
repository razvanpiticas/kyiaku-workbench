import type { Product, Site } from "@workbench/contracts"
import { Plus, RotateCw } from "lucide-react"
import { useEffect, useRef, useState } from "react"

import mentat from "./marks/mentat.svg"

interface WebsiteProps {
  readonly products: readonly Product[]
  readonly sites: readonly Site[]
  readonly active: string | undefined
}

export function Website({ products, sites, active }: WebsiteProps) {
  const [choosing, setChoosing] = useState(false)
  const site = sites.find(({ product }) => product === active)
  const open = products.filter(({ id }) => sites.some(({ product }) => product === id))
  const closed = products.filter(product => !open.includes(product))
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
      {!showChoice &&
        <button type="button" title="Reload website" aria-label="Reload website" onClick={() => void window.workbench.reload(site.product)}>
          <RotateCw />
        </button>}
    </div>
    {showChoice
      ? <SignInChoice products={closed} signIn={signIn} />
      : <SitePane site={site} label={open.find(({ id }) => id === site.product)?.label ?? site.product} />}
  </section>
}

function SignInChoice({ products, signIn }: { products: readonly Product[], signIn: (product: string) => void }) {
  return <div className="choice">
    <h1>Sign in to a product to get started.</h1>
    <p>Each product keeps its own account. Agents don’t get access from this sign-in.</p>
    <div className="choices">
      {products.map(({ id, label }) =>
        <button key={id} type="button" className="outlined" onClick={() => signIn(id)}><Mark product={id} />Sign in to {label}</button>)}
    </div>
  </div>
}

function SitePane({ site, label }: { site: Site, label: string }) {
  return <div className="site">
    {site.refused && <p className="notice" role="status">{refusalText(site.refused, label)}</p>}
    <SiteSlot>
      {site.load === "loading" && <p role="status">Loading {label}…</p>}
      {site.load === "failed" && !site.refused && <div role="alert">
        <h1>Couldn’t load {label}</h1>
        <p>The connection was interrupted. Try loading the page again.</p>
        <button type="button" className="outlined" onClick={() => void window.workbench.reload(site.product)}>Reload</button>
      </div>}
    </SiteSlot>
  </div>
}

function refusalText({ host, signingIn }: NonNullable<Site["refused"]>, label: string): string {
  if (host === undefined) return "That link can’t open here."
  if (signingIn) return `${host} can’t open here. Sign in with your email and password.`
  return `${host} isn’t part of ${label}, so it can’t open here.`
}

/** Keeps the host's website view exactly over this element, and hides it when the element goes away. */
function SiteSlot({ children }: { children: React.ReactNode }) {
  const slot = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = slot.current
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
  }, [])
  return <div className="slot" ref={slot}>{children}</div>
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
