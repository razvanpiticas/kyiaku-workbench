import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { expect, test } from "@playwright/test"

import { shellEnvironment } from "../../apps/desktop/src/infrastructure/shell-environment.ts"

test.skip(process.platform !== "linux", "Runs in tests/native/linux/Dockerfile")

/** Every shell keeps the variables of a login in its own file, written its own way. */
const SHELLS = [
  { shell: "/bin/sh", profile: ".profile", text: "CODEX_HOME='/it is/codex'; export CODEX_HOME\n" },
  { shell: "/bin/bash", profile: ".bash_profile", text: "echo hello\nexport CODEX_HOME='/it is/codex'\n" },
  { shell: "/usr/bin/zsh", profile: ".zprofile", text: "export CODEX_HOME='/it is/codex'\n" },
  { shell: "/usr/bin/fish", profile: ".config/fish/config.fish", text: "status is-login; and set -gx CODEX_HOME '/it is/codex'\n" },
  { shell: "/bin/tcsh", profile: ".login", text: "echo hello\nsetenv CODEX_HOME '/it is/codex'\n" },
]

const original = { ...process.env }
let home: string
test.beforeEach(async () => { home = await mkdtemp(join(tmpdir(), "workbench-shell-")) })
test.afterEach(async () => {
  process.env = { ...original }
  await rm(home, { recursive: true, force: true })
})

for (const { shell, profile, text } of SHELLS) {
  test(`#7 ${shell} tells where its login profile keeps the agents`, async () => {
    await mkdir(dirname(join(home, profile)), { recursive: true })
    await writeFile(join(home, profile), text)
    process.env = { ...original, HOME: home, SHELL: shell }
    const env = await shellEnvironment(home, AbortSignal.timeout(15_000))
    expect(env["CODEX_HOME"]).toBe("/it is/codex")
    expect(env["CLAUDE_CONFIG_DIR"]).toBeUndefined()
    expect(env["PATH"]).toContain("/usr/bin")
  })
}
