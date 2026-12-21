import { defineConfig } from "vitest/config"

export default defineConfig({
  // Only Electron has this one, with the same functions.
  resolve: { alias: { "original-fs": "node:fs" } },
  test: {
    include: ["*.test.ts", "apps/**/*.test.ts", "packages/**/*.test.ts", "packaging/**/*.test.ts", "tests/contracts/**/*.test.ts", "tests/affected/**/*.test.ts"],
    // Many tests start real programs one after the other, and a busy computer takes its time with each. A limit only
    // says when a test gives up on a state.
    testTimeout: 60_000,
    expect: { poll: { timeout: 30_000 } },
  },
})
