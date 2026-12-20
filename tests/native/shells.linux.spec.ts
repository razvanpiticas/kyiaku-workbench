import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"

import { expect, test } from "@playwright/test"

import type { JoinedAgent } from "../../apps/desktop/src/application/sessions.ts"
import { inShell, startProgram } from "../../apps/desktop/src/infrastructure/pty.ts"
import { LocalTabDoors } from "../../apps/desktop/src/infrastructure/session/tab-doors.ts"
import { MemberShells } from "../../apps/desktop/src/infrastructure/shells.ts"
import { shellEnvironment } from "../../apps/desktop/src/infrastructure/shell-environment.ts"

test.skip(process.platform !== "linux", "Runs in tests/native/linux/Dockerfile")

/** Every shell keeps the variables of a login in its own file, written its own way. */
const SHELLS = [
  { shell: "/bin/sh", profile: ".profile", text: "CODEX_HOME='/it is/codex'; export CODEX_HOME\n" },
  { shell: "/bin/bash", profile: ".bash_profile", text: "echo hello\nexport CODEX_HOME='/it is/codex'\n" },
  // Only a terminal's bash reads this file, and many copies of it stop early when nobody is typing.
  { shell: "/bin/bash", profile: ".bashrc", text: "[ -z \"$PS1\" ] && return\nexport CODEX_HOME='/it is/codex'\n" },
  { shell: "/usr/bin/zsh", profile: ".zprofile", text: "export CODEX_HOME='/it is/codex'\n" },
  { shell: "/usr/bin/fish", profile: ".config/fish/config.fish", text: "status is-login; and set -gx CODEX_HOME '/it is/codex'\n" },
  { shell: "/bin/tcsh", profile: ".login", text: "echo hello\nsetenv CODEX_HOME '/it is/codex'\n" },
]

/** Codex gets its settings in this notation, which every shell has to leave alone. */
const SETTING = "a=['''--x''','''/it's $HOME/`b`''']"

const original = { ...process.env }
let home: string
test.beforeEach(async () => { home = await mkdtemp(join(tmpdir(), "workbench-shell-")) })
test.afterEach(async () => {
  process.env = { ...original }
  await rm(home, { recursive: true, force: true })
})

for (const { shell, profile, text } of SHELLS) {
  test(`#7 ${shell} tells what ${profile} says about the agents`, async () => {
    await mkdir(dirname(join(home, profile)), { recursive: true })
    await writeFile(join(home, profile), text)
    process.env = { ...original, HOME: home, SHELL: shell }
    const env = await shellEnvironment(home, AbortSignal.timeout(15_000))
    expect(env["CODEX_HOME"]).toBe("/it is/codex")
    expect(env["CLAUDE_CONFIG_DIR"]).toBeUndefined()
    expect(env["PATH"]).toContain("/usr/bin")
  })
}

test("a value with line breaks and text printed by the profile are read apart", async () => {
  await writeFile(join(home, ".bashrc"), "echo 'A=1'\nexport NOTE='first\nCODEX_HOME=/wrong'\n")
  process.env = { ...original, HOME: home, SHELL: "/bin/bash" }
  const env = await shellEnvironment(home, AbortSignal.timeout(15_000))
  expect(env["NOTE"]).toBe("first\nCODEX_HOME=/wrong")
  expect(env["CODEX_HOME"]).toBeUndefined()
  expect(env["A"]).toBeUndefined()
})

for (const { what, end } of [
  { what: "hands over to another shell", end: "exec fish" },
  { what: "ends after an error", end: "set -e\nfalse" },
]) {
  test(`#7 a .bashrc that ${what} still leaves what the login profile says`, async () => {
    await writeFile(join(home, ".bash_profile"), "export CODEX_HOME='/it is/codex'\n")
    await writeFile(join(home, ".bashrc"), `export NOTE=1\n${end}\n`)
    process.env = { ...original, HOME: home, SHELL: "/bin/bash" }
    const env = await shellEnvironment(home, AbortSignal.timeout(15_000))
    expect(env["CODEX_HOME"]).toBe("/it is/codex")
    expect(env["PATH"]).toContain("/usr/bin")
  })
}

for (const { what, end } of [
  { what: "hands over to another shell", end: "exec fish" },
  { what: "ends after an error", end: "set -e\nfalse" },
  { what: "ends by itself", end: "exit 0" },
  { what: "says goodbye and ends", end: "trap 'echo bye' EXIT\nexit 0" },
  { what: "hands over with bash's own command", end: "builtin exec fish" },
  { what: "hands over without any alias", end: "command exec fish" },
]) {
  test(`#7 a login profile that reads a .bashrc which ${what} still tells what both say`, async () => {
    // Debian's own .profile reads .bashrc like this.
    await writeFile(join(home, ".profile"), "export NOTE='it is'\n. ~/.bashrc\nexport LATER=1\n")
    await writeFile(join(home, ".bashrc"), `export CODEX_HOME='/it is/codex'\n${end}\n`)
    process.env = { ...original, HOME: home, SHELL: "/bin/bash" }
    const env = await shellEnvironment(home, AbortSignal.timeout(15_000))
    expect(env["CODEX_HOME"]).toBe("/it is/codex")
    expect(env["NOTE"]).toBe("it is")
    expect(env["PATH"]).toContain("/usr/bin")
    expect(Object.keys(env).filter(name => name.includes("exec"))).toEqual([])
  })
}

for (const shell of new Set(SHELLS.map(({ shell }) => shell))) {
  test(`#10 ${shell} starts an agent in a terminal and ends with it`, async () => {
    const file = join(home, "it's an agent")
    await writeFile(file, "#!/bin/sh\nread word\necho \"$1 $word $TERM $(stty size) $MARK\"\necho \"$3\"\nexit 4\n")
    await chmod(file, 0o755)
    process.env = { ...original, HOME: home, SHELL: shell }
    let text = ""
    const exitCode = await new Promise<number>(resolve => {
      const program = startProgram(
        inShell({ file, args: ["--no-daemon", "-c", SETTING], env: { ...process.env, MARK: "from-profile" }, cwd: home }),
        { columns: 50, rows: 20 },
        { output: data => { text += data }, ended: resolve },
      )
      program.write("hello\r")
    })
    expect(text).toContain("--no-daemon hello xterm-256color 20 50 from-profile")
    expect(text).toContain(SETTING)
    expect(exitCode).toBe(4)
  })
}

/** A member's own file that puts the real agent before everything else, as the publishers' installers write it. */
const FIRST = [
  { shell: "/bin/sh", file: ".shinit", text: "PATH=\"$HOME/.local/bin:$PATH\"\nMINE=read\nexport MINE\n" },
  { shell: "/bin/bash", file: ".bashrc", text: "export PATH=\"$HOME/.local/bin:$PATH\" MINE=read\n" },
  { shell: "/usr/bin/zsh", file: ".zshrc", text: "export PATH=\"$HOME/.local/bin:$PATH\" MINE=read\n" },
  { shell: "/usr/bin/fish", file: ".config/fish/config.fish", text: "set -gx PATH $HOME/.local/bin $PATH\nset -gx MINE read\n" },
]

for (const { shell, file, text } of FIRST) {
  test(`#10 in a tab ${shell} reads ${file}, starts the agent it was opened for, and connects one that is typed later`, async () => {
    const real = join(home, ".local", "bin", "claude")
    for (const folder of [dirname(real), dirname(join(home, file))]) await mkdir(folder, { recursive: true })
    await writeFile(real, "#!/bin/sh\nfor word; do printf '[%s]' \"$word\"; done\necho \" tab=$WORKBENCH_TAB mine=$MINE\"\n[ \"$2\" = wait ] && read -r answer && echo \"heard $answer\"\nexit 3\n")
    await chmod(real, 0o755)
    await writeFile(join(home, file), text)
    process.env = { ...original, HOME: home, SHELL: shell, ...(shell === "/bin/sh" && { ENV: join(home, file) }) }

    const desktop = join(import.meta.dirname, "..", "..", "apps", "desktop")
    const launcher = join(desktop, "dist", "launcher")
    const asked: (readonly string[])[] = []
    const door = await new LocalTabDoors({
      folder: join(home, "doors"), commands: join(launcher, "commands"),
      program: { file: createRequire(import.meta.url)("electron") as unknown as string, args: [desktop] },
    }).open(crypto.randomUUID(), ({ args, env }): Promise<JoinedAgent> => {
      asked.push(args)
      expect(env["PATH"]).not.toContain(launcher)
      return Promise.resolve({ file: real, connection: { args: ["--session"] } })
    })
    const shells = await MemberShells.find(launcher, home)
    const [own] = shells.all
    if (!own) throw new Error("No shell was found")
    expect(own.label).toBe(shell.split("/").at(-1))
    let seen = ""
    let end: (code: number) => void = () => undefined
    const ended = new Promise<number>(resolve => { end = resolve })
    const program = startProgram(shells.command(own, { folder: home, variables: door.variables, agent: "claude-code" }), { columns: 200, rows: 20 }, {
      output: data => {
        seen += data
        // fish asks its terminal who it is before it goes on.
        if (data.includes("\x1b[c") || data.includes("\x1b[0c")) program.write("\x1b[?1;2c")
      },
      ended: end,
    })
    // eslint-disable-next-line no-control-regex -- A terminal gets its colours and titles between control characters.
    const plain = () => seen.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?<>=]*[ -/]*[@-~]|\x1b[()=>][0-9A-Z]?/g, "")
    /** A shell may drop keys that arrive while it draws its prompt. */
    const settled = async () => {
      for (let before = ""; before !== seen;) {
        before = seen
        await new Promise(resolve => setTimeout(resolve, 700))
      }
    }
    await expect.poll(plain).toContain("[--session] tab= mine=read")
    await settled()
    program.write("claude wait \"two  words\" 'it\"s $HOME'\r")
    await expect.poll(plain).toContain("[--session][wait][two  words][it\"s $HOME] tab= mine=read")
    if (shell !== "/bin/sh") {
      // The shell can put it aside and take it back.
      program.write("\x1a")
      await expect.poll(plain).toMatch(/stopped|suspended/i)
      await settled()
      program.write("fg\r")
      await settled()
    }
    program.write("on\r")
    await expect.poll(plain).toContain("heard on")
    expect(asked).toEqual([[], ["wait", "two  words", "it\"s $HOME"]])
    // Without the window the real one starts all the same.
    await door.close()
    program.write("claude alone\r")
    await expect.poll(plain).toMatch(/Workbench couldn't connect this agent[\s\S]*\[alone\] tab=/)
    program.write("exit\r")
    await ended
  })
}
