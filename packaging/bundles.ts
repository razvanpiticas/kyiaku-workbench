import { chmod, copyFile, cp, mkdir, rm } from "node:fs/promises"
import { join } from "node:path"

import react from "@vitejs/plugin-react"
import { WINDOWS_LINK } from "@workbench/contracts"
import type { InlineConfig } from "vite"

import { currentChannel } from "./channel.ts"
import { compileCSharp, LINK_TARGET } from "./csharp.ts"

export const desktop = join(import.meta.dirname, "..", "apps", "desktop")
export const dist = join(desktop, "dist")
export const renderer = join(desktop, "src", "renderer")

/** The variable that names the renderer's development server. Only `pnpm dev` builds a program that reads it. */
export const DEV_SERVER_VARIABLE = "WORKBENCH_DEV_SERVER"

/**
 * A released build can't serve its page from anywhere else: the reading of the variable is replaced by nothing, so the
 * whole branch and the module behind it drop out of the program. `pnpm dev` leaves the variable to be read at run time.
 */
function shared(mode: "release" | "dev"): InlineConfig {
  return {
    configFile: false,
    logLevel: "warn",
    define: {
      "process.env.WORKBENCH_CHANNEL": JSON.stringify(currentChannel.name),
      ...(mode === "release" && { [`process.env.${DEV_SERVER_VARIABLE}`]: "undefined" }),
    },
  }
}

/** Bundles one privileged entry. Everything except Electron, Node and node-pty's native code ends up inside it. */
export function program(entry: string, folder: string, format: "es" | "cjs", mode: "release" | "dev" = "release", out = dist): InlineConfig {
  return {
    ...shared(mode),
    root: desktop,
    ssr: { target: "node", noExternal: true },
    build: {
      ssr: join(desktop, "src", entry),
      outDir: join(out, folder),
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

/** The window's page. */
export function page(out = dist): InlineConfig {
  return {
    ...shared("release"),
    root: renderer,
    base: "/",
    plugins: [react()],
    build: { outDir: join(out, "renderer"), emptyOutDir: true, target: "chrome156", assetsInlineLimit: 0 },
  }
}

/** The commands and shell scripts of the console's tabs. They stay files of their own, because shells run them. */
export async function launcher(): Promise<void> {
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
