import type { Site } from "@workbench/contracts"
import { expect, test, vi } from "vitest"

import { RealmAccess, type SiteViews } from "./realm-access.ts"

const PRODUCTS = [{ id: "mentat", label: "Mentat" }, { id: "fuseki", label: "Fuseki" }]

function realms() {
  let change: (change: Omit<Site, "product">) => void = () => undefined
  const views = {
    open: vi.fn<SiteViews["open"]>((_product, onChange) => { change = onChange }),
    reload: vi.fn<SiteViews["reload"]>(),
    show: vi.fn<SiteViews["show"]>(),
    place: vi.fn<SiteViews["place"]>(),
  }
  const publish = vi.fn()
  return { access: new RealmAccess(PRODUCTS, views, publish), views, publish, change: (next: Omit<Site, "product">) => change(next) }
}

test("no tab exists before the member chooses a product", () => {
  expect(realms().access.state).toEqual({ open: [], active: undefined })
})

test("signing in opens one view, and asking again only selects it", () => {
  const { access, views } = realms()
  access.signIn("fuseki")
  access.signIn("mentat")
  access.signIn("fuseki")
  expect(views.open).toHaveBeenCalledTimes(2)
  expect(views.show).toHaveBeenLastCalledWith("fuseki")
  expect(access.state).toEqual({
    open: [{ product: "mentat", load: "loading" }, { product: "fuseki", load: "loading" }],
    active: "fuseki",
  })
})

test("a site's progress reaches the window", () => {
  const { access, publish, change } = realms()
  access.signIn("mentat")
  change({ load: "failed" })
  expect(publish).toHaveBeenLastCalledWith({ open: [{ product: "mentat", load: "failed" }], active: "mentat" })
})

test("unknown products and tabs that aren't open are refused", () => {
  const { access, views } = realms()
  expect(access.signIn("other")).toMatchObject({ ok: false, error: { code: "unsupported" } })
  expect(access.open("mentat")).toMatchObject({ ok: false, error: { recovery: "signIn" } })
  expect(access.reload("mentat")).toMatchObject({ ok: false })
  expect(views.open).not.toHaveBeenCalled()
  expect(views.reload).not.toHaveBeenCalled()
})
