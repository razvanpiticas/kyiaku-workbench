import { availableParallelism } from "node:os"

import { defineConfig } from "@playwright/test"

import { ALONE } from "./tests/affected/map.ts"

/** End-to-end specs that need the keyboard focus or real input of the one desktop, or measure time. */
const alone = ALONE.map(name => `**/${name}.spec.ts`)

export default defineConfig({
  // A limit only says when a test gives up on a state. How fast the app is depends on what else the computer does.
  timeout: 240_000,
  expect: { timeout: 30_000, toPass: { timeout: 30_000 } },
  // Every end-to-end test has its own member, folders, ports and fake products, so they run side by side. Each starts
  // Electron, agents and shells, so a quarter of the logical processors is the most that keeps the app's own limits:
  // with half of them, starts took longer than a check may. Name one project in each run: the native and live specs
  // must not share the computer with the end-to-end ones.
  workers: Math.max(1, Math.floor(availableParallelism() / 4)),
  globalSetup: "./tests/electron-ready.ts",
  forbidOnly: true,
  // On GitHub's runners and in the container, a test that fails once runs again on its own: the release gate fails only
  // when it fails twice. Playwright lists a test that passed on the second run as flaky, so it is still seen and fixed.
  retries: process.env["CI"] ? 1 : 0,
  reporter: [["list"]],
  projects: [
    { name: "e2e", testDir: "tests/e2e", testIgnore: alone, fullyParallel: true },
    // Run it on its own, after "e2e": a window of another test would take the focus or the input from these.
    { name: "e2e-alone", testDir: "tests/e2e", testMatch: alone, workers: 1 },
    // The video engine with the real video tools of `pnpm video-tools`, on recordings that it makes once. No Workbench starts.
    { name: "video", testDir: "tests/video", workers: 1 },
    { name: "live", testDir: "tests/live", timeout: 600_000, workers: 1 },
    // One test at a time on a computer. fullyParallel lets --shard split them by test, so a release runs equal parts on several computers.
    { name: "native", testDir: "tests/native", timeout: 900_000, workers: 1, fullyParallel: true },
  ],
})
