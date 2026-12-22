import { posix } from "node:path"

import { HELPER_SWITCH } from "@workbench/contracts"

import type { Channel } from "./channel.ts"
import { linuxUpdates } from "./linux/install.ts"
import { macUpdates } from "./macos/install.ts"

const POWERSHELL_QUOTES = ["'", "${U+2018}", "${U+2019}", "${U+201A}", "${U+201B}"]

/** launchctl's answer when the agent isn't loaded. */
const NOT_LOADED = 3

interface MacStartup {
  readonly home: string
  /** Ends the helper too. Returns launchctl's exit code. */
  unload(label: string): Promise<number>
  removeFile(path: string): Promise<void>
}

interface MacSystem extends MacStartup {
  readonly bundle: string
  /** Ends a helper that an update started outside of launchctl's reach. */
  stopHelper(): Promise<void>
  removeFolder(path: string): Promise<void>
  trash(path: string): Promise<void>
}

/** Removes the startup entry first, so a failure never leaves one that points at a missing app. */
export async function removeFromMac({ startupEntry, appId }: Channel, system: MacSystem): Promise<void> {
  await removeMacStartup(startupEntry, system)
  await system.stopHelper()
  await system.removeFolder(macUpdates(appId, system.home))
  await system.trash(system.bundle)
}

export async function removeMacStartup(entry: string, system: MacStartup): Promise<void> {
  const code = await system.unload(entry)
  if (code !== 0 && code !== NOT_LOADED) throw new Error(`The helper's startup entry couldn't be stopped (${code}).`)
  await system.removeFile(posix.join(system.home, "Library", "LaunchAgents", `${entry}.plist`))
}

/**
 * Hooks for the Windows installer. It always installs for one member and never asks for administrator rights,
 * so its last page can start the app directly. The uninstaller also runs during updates, and only a real
 * removal may touch the login task. The helper has no window the member could close, so it is ended before
 * the installer asks to close Workbench, whichever version in the installed folder it comes from.
 *
 * electron-builder's own check puts the installed folder into PowerShell texts between single quotes, like this hook
 * does. PowerShell takes five characters for such a quote, and a doubled one for the character itself.
 *
 * The check also misses a program that is the only one left, because Windows PowerShell counts a single process as
 * none. Its files would stay behind, so the hook gives the last one time to end and then ends it. Ending it only
 * starts the end: the hook waits until the program is gone, or its .exe is still in use when the files are deleted.
 */
export function windowsInstallerHooks({ productName, startupEntry }: Channel): string {
  const leftBehind = `${productName} was removed, but its startup entry ${startupEntry} could not be deleted. Delete it in Task Scheduler.`
  const lastProgram = "Get-CimInstance -ClassName Win32_Process | ? {$$_.Path -and $$_.Path.StartsWith('$INSTDIR\\', 'CurrentCultureIgnoreCase') -and $$_.Name -ne '${UNINSTALL_FILENAME}'} | % { Wait-Process -Id $$_.ProcessId -Timeout 5 -ErrorAction SilentlyContinue; Stop-Process -Id $$_.ProcessId -Force -ErrorAction SilentlyContinue; Wait-Process -Id $$_.ProcessId -Timeout 15 -ErrorAction SilentlyContinue }"
  return `!include "getProcessInfo.nsh"
!include "WordFunc.nsh"
Var pid
Var installedFolder

!macro customCheckAppRunning
  StrCpy $installedFolder $INSTDIR
${POWERSHELL_QUOTES.map(quote => `  \${WordReplace} "$INSTDIR" "${quote}" "${quote}${quote}" "+" $INSTDIR`).join("\n")}
  nsExec::Exec \`"$PowerShellPath" -NoProfile -NonInteractive -C "Get-CimInstance -ClassName Win32_Process | ? {$$_.Path -and $$_.Path.StartsWith('$INSTDIR\\', 'CurrentCultureIgnoreCase') -and $$_.CommandLine -like '* ${HELPER_SWITCH} *'} | % { Stop-Process -Id $$_.ProcessId -Force }"\`
  Pop $0
  !insertmacro IS_POWERSHELL_AVAILABLE
  !insertmacro _CHECK_APP_RUNNING
  nsExec::Exec \`"$PowerShellPath" -NoProfile -NonInteractive -C "${lastProgram}"\`
  Pop $0
  StrCpy $INSTDIR $installedFolder
!macroend

!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

!macro customFinishPage
  Function StartInstalledApp
    Exec '"$INSTDIR\\\${APP_EXECUTABLE_FILENAME}"'
  FunctionEnd
  !define MUI_FINISHPAGE_RUN
  !define MUI_FINISHPAGE_RUN_FUNCTION StartInstalledApp
  !insertmacro MUI_PAGE_FINISH
!macroend

!macro customUnWelcomePage
  Function un.NameUninstallButton
    GetDlgItem $0 $HWNDPARENT 1
    SendMessage $0 \${WM_SETTEXT} 0 "STR:$(^UninstallBtn)"
  FunctionEnd
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW un.NameUninstallButton
  !define MUI_WELCOMEPAGE_TITLE "Uninstall ${productName}"
  !define MUI_WELCOMEPAGE_TEXT "This removes ${productName} and its background helper from this computer.$\\r$\\n$\\r$\\nYour agents, their sign-ins, plugins and schedules stay."
  !insertmacro MUI_UNPAGE_WELCOME
!macroend

!macro customUnInstall
  \${ifNot} \${isUpdated}
    nsExec::ExecToStack '"$SYSDIR\\schtasks.exe" /Query /TN "${startupEntry}"'
    Pop $0
    Pop $1
    \${if} $0 == 0
      nsExec::ExecToStack '"$SYSDIR\\schtasks.exe" /Delete /TN "${startupEntry}" /F'
      Pop $0
      Pop $1
      \${if} $0 != 0
        MessageBox MB_OK|MB_ICONEXCLAMATION "${leftBehind}" /SD IDOK
      \${endIf}
    \${endIf}
  \${endIf}
!macroend
`
}

/**
 * Runs as root before dpkg or rpm deletes the files. Each member's own entry is removed as that member, then
 * every running helper ends, and then each member's newer versions go. An open window is the member's to close.
 * dpkg passes "remove" or "upgrade". rpm passes how many versions stay.
 */
export function linuxBeforeRemove({ productName, executable, startupEntry }: Channel): string {
  return `#!/bin/sh
set -e
case "$1" in
  remove | 0) ;;
  *) exit 0 ;;
esac
getent passwd | while IFS=: read -r user _ _ _ _ home _; do
  entry="$home/.config/autostart/${startupEntry}.desktop"
  if [ -e "$entry" ] || [ -L "$entry" ]; then
    # Whatever an account put there, the others still get their removal.
    runuser -u "$user" -- rm -f -- "$entry" || true
  fi
done

helpers() {
  for process in /proc/[0-9]*; do
    # Chromium rewrites its own command line into one text.
    case "$(tr '\\0' ' ' < "$process/cmdline")" in
      "/opt/${productName}/${executable} "*"${HELPER_SWITCH} "* | *"/${linuxUpdates(executable)}/versions/"*"/${executable} "*"${HELPER_SWITCH} "*) echo "\${process#/proc/}" ;;
    esac
  done
}
signal=TERM
for attempt in 1 2 3 4 5 6; do
  running=$(helpers 2>/dev/null)
  [ -n "$running" ] || break
  [ "$attempt" -lt 6 ] || signal=KILL
  kill -s "$signal" $running 2>/dev/null || true
  sleep 1
done

getent passwd | while IFS=: read -r user _ _ _ _ home _; do
  updates="$home/${linuxUpdates(executable)}"
  if [ -d "$updates" ]; then
    runuser -u "$user" -- rm -rf -- "$updates" || true
  fi
done
`
}
