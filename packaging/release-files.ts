import type { Release } from "@workbench/contracts"

import type { Channel } from "./channel.ts"

/** The system's word in a file name. */
const SYSTEMS: Readonly<Record<Release["os"], string>> = { win32: "win", linux: "linux", darwin: "mac" }

/**
 * "workbench-win-x64": the start of every file of one build. It holds no version, so the newest release's files keep their
 * names, and it names the arch the same way for every package kind.
 */
export function fileStem({ executable }: Channel, os: Release["os"], arch: Release["arch"]): string {
  return `${executable}-${SYSTEMS[os]}-${arch}`
}
