import { execFile } from "node:child_process"
import { join } from "node:path"
import { promisify } from "node:util"

/** Every Windows has this compiler, and what it makes runs there without anything else. */
const COMPILER = join(process.env["SystemRoot"] ?? "C:\\Windows", "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe")

/** How a program is built. */
export interface CSharpTarget {
  /** A program for 32 bits takes about a third less memory and runs on every Windows that Workbench runs on, but Windows shows it other system folders. */
  readonly platform: "anycpu" | "x86"
  /** A program without a console of its own still uses the input and output it was given, and Windows starts no console host beside it. */
  readonly console: boolean
}

/** Compiles one C# file of Workbench's own. Windows only. */
export async function compileCSharp(source: string, program: string, { platform, console }: CSharpTarget = { platform: "anycpu", console: true }): Promise<void> {
  await promisify(execFile)(COMPILER, [
    "/nologo", `/target:${console ? "exe" : "winexe"}`, `/platform:${platform}`, "/optimize+", "/warnaserror+", "/reference:System.Web.Extensions.dll",
    `/out:${program}`, source,
  ], { windowsHide: true })
}

/** The link of an agent's tool servers, as the build makes it and its test checks it. It needs no console of its own. */
export const LINK_TARGET: CSharpTarget = { platform: "x86", console: false }
