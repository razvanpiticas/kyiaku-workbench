import { defineConfig } from "@playwright/test"

export default defineConfig({
  timeout: 60_000,
  // A session starts several programs one after the other, and a busy computer takes its time with each.
  expect: { timeout: 10_000 },
  workers: 1,
  forbidOnly: true,
  reporter: [["list"]],
  projects: [
    { name: "e2e", testDir: "tests/e2e" },
    { name: "live", testDir: "tests/live", timeout: 600_000 },
    { name: "native", testDir: "tests/native", timeout: 900_000 },
  ],
})
