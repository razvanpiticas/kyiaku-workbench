import { posix } from "node:path"

import type { Channel } from "./channel.ts"

/** launchctl's answer when the agent isn't loaded. */
const NOT_LOADED = 3

interface MacSystem {
  readonly home: string
  readonly bundle: string
  /** Returns launchctl's exit code. */
  unload(label: string): Promise<number>
  removeFile(path: string): Promise<void>
  trash(path: string): Promise<void>
}

/** Removes the startup entry first, so a failure never leaves one that points at a missing app. */
export async function removeFromMac({ startupEntry }: Channel, system: MacSystem): Promise<void> {
  const code = await system.unload(startupEntry)
  if (code !== 0 && code !== NOT_LOADED) throw new Error(`The helper's startup entry couldn't be stopped (${code}).`)
  await system.removeFile(posix.join(system.home, "Library", "LaunchAgents", `${startupEntry}.plist`))
  await system.trash(system.bundle)
}

/**
 * Hooks for the Windows installer. It always installs for one member and never asks for administrator rights,
 * so its last page can start the app directly. The uninstaller also runs during updates, and only a real
 * removal may touch the login task.
 */
export function windowsInstallerHooks({ productName, startupEntry }: Channel): string {
  const leftBehind = `${productName} was removed, but its startup entry ${startupEntry} could not be deleted. Delete it in Task Scheduler.`
  return `!macro customInstallMode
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
 * Runs as root before dpkg or rpm deletes the files. Each member's own entry is removed as that member.
 * dpkg passes "remove" or "upgrade". rpm passes how many versions stay.
 */
export function linuxBeforeRemove({ startupEntry }: Channel): string {
  return `#!/bin/sh
set -e
case "$1" in
  remove | 0) ;;
  *) exit 0 ;;
esac
getent passwd | while IFS=: read -r user _ _ _ _ home _; do
  entry="$home/.config/autostart/${startupEntry}.desktop"
  if [ -e "$entry" ] || [ -L "$entry" ]; then
    runuser -u "$user" -- rm -f -- "$entry"
  fi
done
`
}
