import { expect, test } from "vitest"

import { CHANNELS } from "./channel.ts"
import { planRelease, RELEASE_BASELINE, releaseNotes } from "./release-plan.ts"

const { production, dev, test: testChannel } = CHANNELS

test("the first production release is 0.1.0, compared with release-baseline", () => {
  expect(planRelease({ channel: production, declared: "0.1.0", tags: [RELEASE_BASELINE], run: 3 })).toEqual({
    version: "0.1.0", tag: "v0.1.0", title: "Workbench 0.1.0", prerelease: false, base: RELEASE_BASELINE,
  })
})

test("a dev release before the first production release builds towards 0.1.0", () => {
  expect(planRelease({ channel: dev, declared: "0.1.0", tags: [RELEASE_BASELINE], run: 7 })).toEqual({
    version: "0.1.0-dev.7", tag: "v0.1.0-dev.7", title: "Workbench Dev 0.1.0-dev.7", prerelease: true, base: RELEASE_BASELINE,
  })
})

test("the next release follows the last production tag, and dev tags and release-baseline don't count", () => {
  const tags = [RELEASE_BASELINE, "v0.1.3", "v0.1.4", "v0.1.5-dev.40"]
  expect(planRelease({ channel: production, declared: "0.1.0", tags, run: 42 })).toMatchObject({ version: "0.1.5", tag: "v0.1.5", base: "v0.1.4" })
  expect(planRelease({ channel: dev, declared: "0.1.0", tags, run: 42 })).toMatchObject({ version: "0.1.5-dev.42", tag: "v0.1.5-dev.42", base: "v0.1.4" })
})

test("tags are ordered by number, not as text", () => {
  expect(planRelease({ channel: production, declared: "0.1.0", tags: ["v0.1.9", "v0.1.10", "v0.1.2"], run: 1 })).toMatchObject({ version: "0.1.11", base: "v0.1.10" })
})

test("a new minor starts at patch 0 and compares with the last release of the minor before", () => {
  expect(planRelease({ channel: production, declared: "0.2.0", tags: ["v0.1.9"], run: 1 })).toMatchObject({ version: "0.2.0", tag: "v0.2.0", base: "v0.1.9" })
})

test("without a production tag or release-baseline there is nothing to compare with", () => {
  expect(() => planRelease({ channel: production, declared: "0.1.0", tags: [], run: 1 })).toThrow("No production tag and no release-baseline tag to compare with")
  expect(() => planRelease({ channel: dev, declared: "0.1.0", tags: ["v0.1.0-dev.3"], run: 4 })).toThrow("No production tag")
})

test("a declared version the release contract refuses is refused", () => {
  expect(() => planRelease({ channel: production, declared: "0.1", tags: [RELEASE_BASELINE], run: 1 })).toThrow()
  expect(() => planRelease({ channel: production, declared: "0.1.0-beta.1", tags: [RELEASE_BASELINE], run: 1 })).toThrow()
})

test("a declared minor older than the last release is refused", () => {
  expect(() => planRelease({ channel: production, declared: "0.1.0", tags: ["v0.2.3"], run: 1 }))
    .toThrow("apps/desktop/package.json declares 0.1, older than the last release v0.2.3")
})

test("a dev release needs a run number, and the test channel is never released", () => {
  expect(() => planRelease({ channel: dev, declared: "0.1.0", tags: [RELEASE_BASELINE], run: Number.NaN })).toThrow("A dev release needs the workflow's run number")
  expect(() => planRelease({ channel: testChannel, declared: "0.1.0", tags: [RELEASE_BASELINE], run: 1 })).toThrow("The test channel is never released")
})

test("the notes list each commit subject in git's order", () => {
  expect(releaseNotes(["KWB-6: Publish releases", "KWB-6: Sign Linux files"])).toBe("- KWB-6: Publish releases\n- KWB-6: Sign Linux files\n")
  expect(releaseNotes([])).toBe("")
})
