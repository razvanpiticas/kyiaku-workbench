import { posix } from "node:path"

import { BACKGROUND_SWITCH, HELPER_SWITCH } from "@workbench/contracts"

import type { Channel } from "./channel.ts"
import { linuxUpdates } from "./linux/install.ts"
import { macUpdates } from "./macos/install.ts"

/**
 * What the video editor downloaded and made for itself in the app data folder: the tools, copies of recordings that
 * play, the sample, the pieces of a video that was not finished, the finished parts of videos, and the files of looks,
 * which Benevox has too. They take gigabytes and are worth nothing without Workbench. The member's own settings and finished videos stay, and so do the pictures that were pasted into a video
 * ("pasted"): they are nowhere else.
 */
const VIDEO_FOLDERS = ["tools", "cache", "sample", "exports", "parts", "looks", "person"]

/** How often a removal looks again for the program's file, which Windows holds for a moment, and how long it waits in between. */
const REMOVE_TRIES = 120
const REMOVE_PAUSE_MS = 250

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
 * removal may touch the login task. The helper has no window the member could close, and neither has a Workbench that it
 * started for a routine, so both are ended before the installer asks to close Workbench, whichever version in the
 * installed folder they come from. The routine's agent ends with them. One whose window the member opened meanwhile is
 * theirs to close.
 *
 * electron-builder's own check puts the installed folder into PowerShell texts between single quotes, like this hook
 * does. PowerShell takes five characters for such a quote, and a doubled one for the character itself.
 *
 * That check takes every program whose path starts with the folder's text, and "Workbench Dev" starts with "Workbench".
 * So it gets the folder with a backslash at its end, and the other channels go on. NSIS cuts a last backslash off this
 * variable, so an empty PowerShell text follows it.
 *
 * The check also misses a program that is the only one left, because Windows PowerShell counts a single process as
 * none. Its files would stay behind, so the hook gives the last one time to end and then ends it.
 *
 * Windows holds the file of a program for a moment after the program ended, and no list of processes shows that. NSIS
 * leaves such a file behind without a word, so a removal deletes the folder again until the program's file is gone.
 *
 * electron-builder's installer keeps a copy of itself in a folder of its own, which its uninstaller leaves behind.
 *
 * The program registers the links that open it by itself, for this member only, so its removal takes them away.
 */
export function windowsInstallerHooks({ productName, executable, startupEntry, scheme }: Channel): string {
  const leftBehind = `${productName} was removed, but its startup entry ${startupEntry} could not be deleted. Delete it in Task Scheduler.`
  const installed = "Get-CimInstance -ClassName Win32_Process | ? {$$_.Path -and $$_.Path.StartsWith('$INSTDIR\\', 'CurrentCultureIgnoreCase')}"
  const withoutWindow = [
    `$$own = @(${installed})`,
    `$$own | ? {$$_.CommandLine -like '* ${HELPER_SWITCH} *'} | % { Stop-Process -Id $$_.ProcessId -Force }`,
    `$$own | ? {$$_.CommandLine -match ' ${BACKGROUND_SWITCH}( |$$)' -and (Get-Process -Id $$_.ProcessId -ErrorAction SilentlyContinue).MainWindowHandle -eq 0} | % { & '$SYSDIR\\taskkill.exe' /PID $$_.ProcessId /T /F }`,
  ].join("; ")
  const lastProgram = "Get-CimInstance -ClassName Win32_Process | ? {$$_.Path -and $$_.Path.StartsWith('$INSTDIR\\', 'CurrentCultureIgnoreCase') -and $$_.Name -ne '${UNINSTALL_FILENAME}'} | % { Wait-Process -Id $$_.ProcessId -Timeout 5 -ErrorAction SilentlyContinue; Stop-Process -Id $$_.ProcessId -Force -ErrorAction SilentlyContinue }"
  return `!include "getProcessInfo.nsh"
!include "WordFunc.nsh"
Var pid
Var installedFolder
Var quotedFolder

!macro customCheckAppRunning
  StrCpy $installedFolder $INSTDIR
${POWERSHELL_QUOTES.map(quote => `  \${WordReplace} "$INSTDIR" "${quote}" "${quote}${quote}" "+" $INSTDIR`).join("\n")}
  nsExec::Exec \`"$PowerShellPath" -NoProfile -NonInteractive -C "${withoutWindow}"\`
  Pop $0
  !insertmacro IS_POWERSHELL_AVAILABLE
  StrCpy $quotedFolder $INSTDIR
  StrCpy $INSTDIR "$INSTDIR\\'+'"
  !insertmacro _CHECK_APP_RUNNING
  StrCpy $INSTDIR $quotedFolder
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
  !define MUI_WELCOMEPAGE_TEXT "This removes ${productName} and its background helper from this computer.$\\r$\\n$\\r$\\nYour agents, their sign-ins, plugins and schedules stay, and so do ${productName}'s own settings."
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
    DeleteRegKey HKCU "Software\\Classes\\${scheme}"
    RMDir /r "$LOCALAPPDATA\\${executable}-updater"
${VIDEO_FOLDERS.map(folder => `    RMDir /r "$APPDATA\\${productName}\\video\\${folder}"`).join("\n")}
    SetOutPath $TEMP
    StrCpy $0 0
    removeFolder:
    RMDir /r $INSTDIR
    \${if} \${FileExists} "$INSTDIR\\\${APP_EXECUTABLE_FILENAME}"
    \${andIf} $0 < ${REMOVE_TRIES}
      IntOp $0 $0 + 1
      Sleep ${REMOVE_PAUSE_MS}
      Goto removeFolder
    \${endIf}
  \${endIf}
!macroend
`
}

/**
 * Runs as root before dpkg or rpm deletes the files. Each member's own entry is removed as that member, then
 * every running helper ends, and every Workbench that a helper started for a routine, and then each member's newer
 * versions go, and what the video editor downloaded and made for itself. An open window is the member's to close.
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

withoutWindow() {
  for process in /proc/[0-9]*; do
    # Chromium rewrites its own command line into one text.
    case "$(tr '\\0' ' ' < "$process/cmdline")" in
${[HELPER_SWITCH, BACKGROUND_SWITCH].map(own => `      "/opt/${productName}/${executable} "*"${own} "* | *"/${linuxUpdates(executable)}/versions/"*"/${executable} "*"${own} "*) echo "\${process#/proc/}" ;;`).join("\n")}
    esac
  done
}
signal=TERM
for attempt in 1 2 3 4 5 6; do
  running=$(withoutWindow 2>/dev/null)
  [ -n "$running" ] || break
  [ "$attempt" -lt 6 ] || signal=KILL
  kill -s "$signal" $running 2>/dev/null || true
  sleep 1
done

getent passwd | while IFS=: read -r user _ _ _ _ home _; do
  for own in "${linuxUpdates(executable)}" ${VIDEO_FOLDERS.map(folder => `".config/${productName}/video/${folder}"`).join(" ")}; do
    if [ -d "$home/$own" ]; then
      runuser -u "$user" -- rm -rf -- "$home/$own" || true
    fi
  done
done
`
}
