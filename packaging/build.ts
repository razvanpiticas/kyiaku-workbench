import { join } from "node:path"

import react from "@vitejs/plugin-react"
import { build, type InlineConfig } from "vite"

import { currentChannel } from "./channel.ts"

const desktop = join(import.meta.dirname, "..", "apps", "desktop")
const dist = join(desktop, "dist")

const shared: InlineConfig = {
  configFile: false,
  logLevel: "warn",
  define: { "process.env.WORKBENCH_CHANNEL": JSON.stringify(currentChannel.name) },
}

/** Bundles one privileged entry. Everything except Electron, Node and node-pty's native code ends up inside it. */
function program(entry: string, folder: string, format: "es" | "cjs"): InlineConfig {
  return {
    ...shared,
    root: desktop,
    ssr: { target: "node", noExternal: true },
    build: {
      ssr: join(desktop, "src", entry),
      outDir: join(dist, folder),
      emptyOutDir: true,
      target: "node24",
      rolldownOptions: {
        external: ["electron", "node-pty", "original-fs"],
        output: format === "cjs"
          ? { format, entryFileNames: "[name].cjs", codeSplitting: false }
          : { format, entryFileNames: "[name].js", chunkFileNames: "[name]-[hash].js" },
      },
    },
  }
}

await build({
  ...shared,
  root: join(desktop, "src", "renderer"),
  base: "/",
  plugins: [react()],
  build: { outDir: join(dist, "renderer"), emptyOutDir: true, target: "chrome156", assetsInlineLimit: 0 },
})
await build(program("main.ts", "main", "es"))
await build(program("preload/index.ts", "preload", "cjs"))
console.log(`Built ${currentChannel.productName} in ${dist}`)
