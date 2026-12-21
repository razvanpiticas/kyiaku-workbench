import { execFile } from "node:child_process"
import { promisify } from "node:util"

/** What a program and everything it started take at this moment. */
export interface Usage {
  readonly programs: number
  /** Memory that no other program shares, in MB. */
  readonly privateMb: number
  /**
   * The same for the links between agents and the window, which each session starts four of. Codex's own command line
   * names the switch too, inside quotes, so only a switch that stands alone counts.
   */
  readonly linksMb: number
  /** Time of one processor core in the last seconds, in percent. */
  readonly coresPercent: number
}

const SECONDS = 10

/** Looks twice, some seconds apart, at the whole tree below a process. Windows only. */
export async function usageOf(root: number): Promise<Usage> {
  const script = `
    function Get-Tree($all, $id) { $all | Where-Object { $_.ProcessId -eq $id }; $all | Where-Object { $_.ParentProcessId -eq $id } | ForEach-Object { Get-Tree $all $_.ProcessId } }
    function Get-Cpu($ids) { (Get-Process -Id $ids -ErrorAction Ignore | Measure-Object -Property CPU -Sum).Sum }
    $tree = @(Get-Tree @(Get-CimInstance Win32_Process) ${root})
    $ids = $tree.ProcessId
    $before = Get-Cpu $ids; Start-Sleep ${SECONDS}; $after = Get-Cpu $ids
    $links = ($tree | Where-Object { $_.CommandLine -match '\\s--session\\s' }).ProcessId
    $bytes = { param($of) if ($of) { (Get-Process -Id $of -ErrorAction Ignore | Measure-Object -Property PrivateMemorySize64 -Sum).Sum } else { 0 } }
    @{ programs = $ids.Count; privateMb = [Math]::Round((& $bytes $ids) / 1MB); linksMb = [Math]::Round((& $bytes $links) / 1MB); coresPercent = [Math]::Round(($after - $before) / ${SECONDS} * 100, 1) } | ConvertTo-Json -Compress`
  const { stdout } = await promisify(execFile)("powershell.exe", ["-NoProfile", "-Command", script])
  return JSON.parse(stdout) as Usage
}
