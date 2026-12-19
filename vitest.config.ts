import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    include: ["*.test.ts", "apps/**/*.test.ts", "packages/**/*.test.ts", "packaging/**/*.test.ts", "tests/contracts/**/*.test.ts"],
    // Many tests start real programs one after the other, and a busy computer takes its time with each.
    testTimeout: 30_000,
  },
})
