import { execFile } from "node:child_process"
import { chmod, copyFile, cp, mkdir, rm } from "node:fs/promises"
import { join } from "node:path"
import { promisify } from "node:util"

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
  // Every Windows has this compiler, and what it makes runs there without anything else.
  const compiler = join(process.env["SystemRoot"] ?? "C:\\Windows", "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe")
  for (const name of names) {
    await promisify(execFile)(compiler, [
      "/nologo", "/target:exe", "/platform:anycpu", "/optimize+", "/warnaserror+", "/reference:System.Web.Extensions.dll",
      `/out:${join(commands, `${name}.exe`)}`, join(source, "launcher.cs"),
    ], { windowsHide: true })
  }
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
