import { expect, test } from "vitest"

import { linkFrom } from "./open-link.ts"

const SCHEME = "kyiaku-workbench"
const PROJECT = "/dashboard/editor/projects/0194a000-0000-7000-8000-00000000000a"

test.each([PROJECT, "/dashboard/editor"])("opens %s of Benevox, wherever the link stands among the arguments", path => {
  const link = { product: "benevox", path }
  expect(linkFrom(["Workbench.exe", `${SCHEME}://benevox${path}`, "--original-process-start-time=1"], SCHEME)).toEqual(link)
  // Browsers write the scheme and the site's name in small letters. Whoever types a link may not.
  expect(linkFrom([`Kyiaku-Workbench://Benevox${path}`], SCHEME)).toEqual(link)
})

test.each([
  `${SCHEME}://benevox`,
  `${SCHEME}://benevox/`,
  `${SCHEME}://benevox/dashboard`,
  `${SCHEME}://benevox/dashboard/billing`,
  `${SCHEME}://benevox/dashboard/editor/projects/new`,
  `${SCHEME}://benevox${PROJECT}/..`,
  `${SCHEME}://benevox${PROJECT}?then=//example.test`,
  `${SCHEME}://benevox${PROJECT} --background`,
  `${SCHEME}://benevox.example.test${PROJECT}`,
  `${SCHEME}://member@benevox${PROJECT}`,
  `${SCHEME}://mentat${PROJECT}`,
  `${SCHEME}:benevox${PROJECT}`,
  // Another channel's link is for that channel's program.
  `${SCHEME}-dev://benevox${PROJECT}`,
  `https://benevox.dev${PROJECT}`,
])("opens nothing for %s", link => expect(linkFrom(["Workbench.exe", link], SCHEME)).toBeUndefined())

test("a start without a link opens nothing", () => expect(linkFrom(["Workbench.exe", "--background"], SCHEME)).toBeUndefined())
