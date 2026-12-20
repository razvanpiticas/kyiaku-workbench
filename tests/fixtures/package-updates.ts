import { mkdir, rm } from "node:fs/promises"
import { join } from "node:path"

import { packageWorkbench } from "../../packaging/package.ts"

const BROKEN = { files: [{ from: import.meta.dirname, to: "dist/main", filter: ["broken-main.js"] }], main: "dist/main/broken-main.js" }

/** Releases after the packaged one, signed with the same test key. Needs a finished `pnpm package`. */
const RELEASES = [
  { version: "0.2.0" },
  /** Its window never opens. */
  { version: "0.3.0", program: BROKEN },
  /** Its window opens, but its helper ends at once. */
  { version: "0.4.0", program: BROKEN },
  /** Its page loads and shows nothing. */
  { version: "0.5.0", program: BROKEN },
  /** Its helper runs on and answers nobody. */
  { version: "0.6.0", program: BROKEN },
  /** A package to install by hand over a waiting update. Windows forgets that update together with the folder. */
  ...process.platform === "linux" ? [{ version: "0.7.0", installers: true }] : [],
]

// The packager spends most of its time on size, which no test needs.
process.env["ELECTRON_BUILDER_COMPRESSION_LEVEL"] = "1"
for (const release of RELEASES) {
  const output = join(import.meta.dirname, "..", "..", "artifacts", "updates", release.version)
  await rm(output, { recursive: true, force: true })
  await mkdir(output, { recursive: true })
  await packageWorkbench({ installers: false, ...release, output })
  for (const folder of ["win-unpacked", "linux-unpacked", ".cache"]) await rm(join(output, folder), { recursive: true, force: true })
}
