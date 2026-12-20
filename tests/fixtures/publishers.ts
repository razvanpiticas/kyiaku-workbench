import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { join } from "node:path"

const FOLDER = join(import.meta.dirname, "publishers")
const CLAUDE = "https://downloads.claude.ai/claude-code-releases"
const CODEX = "https://releases.openai.com/codex"

export const CLAUDE_VERSION = "2.1.352"
export const CODEX_VERSION = "0.179.0"
export const CLAUDE_MANIFEST = `${CLAUDE}/${CLAUDE_VERSION}/manifest.json`
export const CODEX_MIRROR = `https://api.github.com/repos/openai/codex/releases/tags/rust-v${CODEX_VERSION}`

export const TREG_METADATA = "https://treg.to/.well-known/oauth-protected-resource"

export function claudeBinary(): string {
  return `${CLAUDE}/${CLAUDE_VERSION}/${process.platform}-${process.arch}/claude${process.platform === "win32" ? ".exe" : ""}`
}

export function codexInstaller(): string {
  return `${CODEX}/releases/${CODEX_VERSION}/install.${process.platform === "win32" ? "ps1" : "sh"}`
}

/** The package for this computer, as OpenAI names it. */
export function codexPackage(): string {
  const arch = process.arch === "arm64" ? "aarch64" : "x86_64"
  const system = { win32: "pc-windows-msvc", darwin: "apple-darwin" }[process.platform as string] ?? "unknown-linux-musl"
  return `${CODEX}/releases/${CODEX_VERSION}/codex-package-${arch}-${system}.tar.gz`
}

/** Both release lists name these bytes as the package for this computer. */
export function listPackage(routes: Routes, bytes: Buffer): void {
  const list = JSON.parse((routes[CODEX_MIRROR] ?? Buffer.of()).toString("utf8")) as { assets: { name: string, digest: string }[] }
  for (const asset of list.assets) if (codexPackage().endsWith(`/${asset.name}`)) asset.digest = `sha256:${createHash("sha256").update(bytes).digest("hex")}`
  for (const url of [CODEX_MIRROR, `${CODEX}/channels/latest`, `${CODEX}/releases/${CODEX_VERSION}/release.json`]) routes[url] = Buffer.from(JSON.stringify(list))
}

/** OpenAI's own installer for macOS and Linux. */
export function recordedCodexScript(): Promise<Buffer> {
  return readFile(join(FOLDER, `codex-${CODEX_VERSION}-install.sh`))
}

export type Routes = Record<string, Buffer>

/** What the publishers served on 2026-12-18. The Claude Code list still carries Anthropic's real signature. Treg's list is from 2026-12-19. */
export async function recordedPublishers(): Promise<Routes> {
  const manifest = await readFile(join(FOLDER, `claude-code-${CLAUDE_VERSION}-manifest.json`))
  const codex = await readFile(join(FOLDER, `codex-${CODEX_VERSION}-release.json`))
  return {
    [`${CLAUDE}/latest`]: Buffer.from(CLAUDE_VERSION),
    [CLAUDE_MANIFEST]: manifest,
    [`${CLAUDE_MANIFEST}.sig`]: await readFile(join(FOLDER, `claude-code-${CLAUDE_VERSION}-manifest.json.sig`)),
    [`${CODEX}/channels/latest`]: codex,
    [`${CODEX}/releases/${CODEX_VERSION}/release.json`]: codex,
    [CODEX_MIRROR]: codex,
    [TREG_METADATA]: await readFile(join(FOLDER, "treg-protected-resource.json")),
  }
}

export function replace(bytes: Buffer, from: string, to: string): Buffer {
  const text = bytes.toString("utf8")
  if (!text.includes(from)) throw new Error(`The fixture has no ${from}`)
  return Buffer.from(text.replaceAll(from, to))
}
