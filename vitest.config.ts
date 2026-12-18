import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    include: ["*.test.ts", "apps/**/*.test.ts", "packages/**/*.test.ts", "packaging/**/*.test.ts", "tests/contracts/**/*.test.ts"],
  },
})
