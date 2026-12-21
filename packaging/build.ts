import { chmod, copyFile, cp, mkdir, rm } from "node:fs/promises"
import { join } from "node:path"

import react from "@vitejs/plugin-react"
import { WINDOWS_LINK } from "@workbench/contracts"
import { build, type InlineConfig } from "vite"

import { currentChannel } from "./channel.ts"
import { compileCSharp, LINK_TARGET } from "./csharp.ts"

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

/** The commands and shell scripts of the console's tabs. They stay files of their own, because shells run them. */
async function launcher(): Promise<void> {
  const [source, made] = [join(desktop, "src", "launcher"), join(dist, "launcher")]
  const commands = join(made, "commands")
  await rm(made, { recursive: true, force: true })
  await mkdir(commands, { recursive: true })
  await cp(join(source, "shells"), join(made, "shells"), { recursive: true })
  const names = ["claude", "codex"]
  if (process.platform !== "win32") {
    for (const name of names) {
      await copyFile(join(source, "agent.sh"), join(commands, name))
      await chmod(join(commands, name), 0o755)
    }
    return
  }
  for (const name of names) await compileCSharp(join(source, "launcher.cs"), join(commands, `${name}.exe`))
  // The link of an agent's tool servers, four for each session. It stays out of the commands, which the shell of a tab
  // finds by name. It opens no system file, so it can take the smaller 32 bits. The launcher can't: it starts programs.
  await compileCSharp(join(source, "link.cs"), join(made, WINDOWS_LINK), LINK_TARGET)
}

await launcher()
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
