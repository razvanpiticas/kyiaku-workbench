import { defineConfig } from "@playwright/test"

export default defineConfig({
  // A limit only says when a test gives up on a state. How fast the app is depends on what else the computer does.
  timeout: 240_000,
  expect: { timeout: 30_000, toPass: { timeout: 30_000 } },
  workers: 1,
  forbidOnly: true,
  reporter: [["list"]],
  projects: [
    { name: "e2e", testDir: "tests/e2e" },
    { name: "live", testDir: "tests/live", timeout: 600_000 },
    { name: "native", testDir: "tests/native", timeout: 900_000 },
  ],
})
