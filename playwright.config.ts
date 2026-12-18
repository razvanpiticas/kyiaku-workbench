import { defineConfig } from "@playwright/test"

export default defineConfig({
  timeout: 60_000,
  workers: 1,
  forbidOnly: true,
  reporter: [["list"]],
  projects: [
    { name: "e2e", testDir: "tests/e2e" },
    { name: "native", testDir: "tests/native", timeout: 900_000 },
  ],
})
