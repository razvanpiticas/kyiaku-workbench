# Asks a window what a click at a point of it would reach, and clicks there the way Windows does. It answers one line
# for each "hit X Y" or "click X Y", in pixels of the window's own area. Nothing moves the real mouse.
param([Parameter(Mandatory)][long]$Window)
$ErrorActionPreference = "Stop"
Add-Type -Namespace Native -Name Pointer -MemberDefinition @'
public struct Point { public int X, Y; }
[DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(System.IntPtr value);
[DllImport("user32.dll")] public static extern bool ClientToScreen(System.IntPtr window, ref Point point);
[DllImport("user32.dll")] public static extern System.IntPtr SendMessageTimeout(System.IntPtr window, uint message, System.IntPtr first, System.IntPtr second, uint flags, uint milliseconds, out System.IntPtr result);
[DllImport("user32.dll")] public static extern bool PostMessage(System.IntPtr window, uint message, System.IntPtr first, System.IntPtr second);
[DllImport("user32.dll")] public static extern bool IsZoomed(System.IntPtr window);
'@
[void][Native.Pointer]::SetProcessDpiAwarenessContext([IntPtr](-4))
$handle = [IntPtr]$Window
function Join-Point([int]$x, [int]$y) { [IntPtr](($y -shl 16) -bor ($x -band 0xffff)) }
$CLIENT = 1
# Minimise, maximise or restore, and close.
$COMMANDS = @{ 8 = 0xF020; 9 = 0xF030; 20 = 0xF060 }

while ($null -ne ($line = [Console]::In.ReadLine())) {
  $action, $x, $y = $line -split " "
  $screen = New-Object Native.Pointer+Point
  $screen.X = [int]$x
  $screen.Y = [int]$y
  [void][Native.Pointer]::ClientToScreen($handle, [ref]$screen)
  $outside = Join-Point $screen.X $screen.Y
  $hit = [IntPtr]::Zero
  # WM_NCHITTEST. Windows asks this before every message of the mouse, and the answer decides what the window gets.
  if ([Native.Pointer]::SendMessageTimeout($handle, 0x84, [IntPtr]::Zero, $outside, 2, 10000, [ref]$hit) -eq [IntPtr]::Zero) { throw "The window doesn't answer" }
  if ($action -eq "click") {
    if ([long]$hit -eq $CLIENT) {
      $inside = Join-Point $x $y
      [void][Native.Pointer]::PostMessage($handle, 0x200, [IntPtr]::Zero, $inside)
      [void][Native.Pointer]::PostMessage($handle, 0x201, [IntPtr]1, $inside)
      [void][Native.Pointer]::PostMessage($handle, 0x202, [IntPtr]::Zero, $inside)
    }
    # Windows follows a press on a window button with the real mouse, which nothing here may move, and then sends its command.
    # A press on the caption would start a move in the same way. The page hears of neither.
    elseif ($COMMANDS.ContainsKey([int]$hit)) {
      $command = $COMMANDS[[int]$hit]
      if ($command -eq 0xF030 -and [Native.Pointer]::IsZoomed($handle)) { $command = 0xF120 }
      [void][Native.Pointer]::PostMessage($handle, 0x112, [IntPtr]$command, $outside)
    }
  }
  [Console]::Out.WriteLine([long]$hit)
}
