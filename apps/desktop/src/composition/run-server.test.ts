import type { Account, ProductDescriptor } from "@workbench/products"
import { expect, test, vi } from "vitest"

import type { ProductLine } from "../infrastructure/access/product-line.ts"
import type { SiteAccess } from "../infrastructure/access/site-access.ts"
import { serveRun } from "./run-server.ts"

const MEMBER: Account = { id: "member", name: "member@example.test" }

/** A product whose site was asked by nobody yet, as in a Workbench without its window. */
function site(id: string, pass: () => Promise<Account | undefined>) {
  const access = { pass: vi.fn(async () => {
    const account = await pass()
    return account && { account, accessToken: "token" }
  }) }
  const line = { product: { id, label: id } as ProductDescriptor, account: undefined, watch: () => () => undefined }
  return { access: access as unknown as SiteAccess, line: line as unknown as ProductLine }
}

test("a run has the tools of every product that the member is signed in to, also when nobody asked the sites before", async () => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => undefined)
  const desks = await serveRun({ product: "mentat", account: MEMBER.id }, [
    site("mentat", () => Promise.reject(new Error("the account of the start counts here"))),
    site("fuseki", () => Promise.resolve(MEMBER)),
    site("benevox", () => Promise.resolve(undefined)),
    site("offline", () => Promise.reject(new Error("The site gave no answer"))),
  ], "0.1.0", new AbortController().signal)
  expect(Object.keys(desks)).toEqual(["mentat", "fuseki"])
  expect(logged).toHaveBeenCalledOnce()
  logged.mockRestore()
  await Promise.all(Object.values(desks).map(desk => desk.close()))
})
