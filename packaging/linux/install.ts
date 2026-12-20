import { posix } from "node:path"

import type { Channel } from "../channel.ts"
import type { Layout } from "../layout.ts"

/**
 * The package itself belongs to root, so a member's versions go to their home folder. No administrator is asked,
 * and the previous version stays untouched.
 */
export function linuxLayout({ executable }: Channel, home: string): Layout {
  return {
    archive: "tar.gz",
    versions: () => posix.join(home, linuxUpdates(executable), "versions"),
    program: folder => posix.join(folder, executable),
    unpack: archive => ({ file: "/bin/tar", args: ["-xzf", archive, "--strip-components=1"] }),
  }
}

/** Inside every member's home folder. Fixed, because the AppArmor profile and the removal hook name it too. */
export function linuxUpdates(executable: string): string {
  return posix.join(".local", "share", executable)
}

/**
 * Ubuntu 23.10 and later let a program build Chromium's sandbox only under a profile that names its path. The
 * second profile names every member's versions. It grants a member nothing new, because by default anyone may run
 * any program under an unconfined profile with aa-exec.
 */
export function linuxAppArmorProfile({ productName, executable }: Channel): string {
  return `abi <abi/4.0>,
include <tunables/global>

${unconfined(executable, `/opt/${productName}/${executable}`)}
${unconfined(`${executable}-updates`, `@{HOME}/${linuxUpdates(executable)}/versions/*/${executable}`)}`
}

function unconfined(name: string, path: string): string {
  return `profile "${name}" "${path}" flags=(unconfined) {
  userns,

  # Site-specific additions and overrides. See local/README for details.
  include if exists <local/${name}>
}
`
}
