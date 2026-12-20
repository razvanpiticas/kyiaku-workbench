# Reads and presses controls of one program's window, the way a screen reader does.
param(
  [Parameter(Mandatory)][ValidateSet("press", "read", "save", "close")][string]$Action,
  [Parameter(Mandatory)][string]$Title,
  [Parameter(Mandatory)][string]$Folder,
  [string]$Name,
  [string]$File,
  [int]$Seconds = 60
)
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Drawing
Add-Type -Namespace Native -Name Window -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool PrintWindow(System.IntPtr window, System.IntPtr device, uint flags);
[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
[DllImport("user32.dll")] public static extern bool PostMessage(System.IntPtr window, uint message, System.IntPtr first, System.IntPtr second);
[DllImport("user32.dll")] public static extern System.IntPtr GetParent(System.IntPtr window);
[DllImport("user32.dll")] public static extern int GetDlgCtrlID(System.IntPtr control);
[DllImport("user32.dll")] public static extern bool GetWindowRect(System.IntPtr window, out Rectangle bounds);
public struct Rectangle { public int Left, Top, Right, Bottom; }
'@
[void][Native.Window]::SetProcessDPIAware()
$scope = [System.Windows.Automation.TreeScope]
$element = [System.Windows.Automation.AutomationElement]
$until = (Get-Date).AddSeconds($Seconds)
. (Join-Path $PSScriptRoot "wait-for.ps1")

# Another copy of Workbench can have a window with the same title, so the program's own folder decides. The installer's
# title ends with a space, so names are compared without the space around them. A window that closed since the list was
# made has no name at all.
$window = Wait-For $until "window named $Title" {
  $element::RootElement.FindAll($scope::Children, [System.Windows.Automation.Condition]::TrueCondition) | Where-Object {
    "$($_.Current.Name)".Trim() -eq $Title -and "$((Get-Process -Id $_.Current.ProcessId).Path)".StartsWith("$Folder\", "OrdinalIgnoreCase")
  } | Select-Object -First 1
}

switch ($Action) {
  "press" {
    $button = New-Object System.Windows.Automation.AndCondition(
      (New-Object System.Windows.Automation.PropertyCondition($element::NameProperty, $Name)),
      (New-Object System.Windows.Automation.PropertyCondition($element::ClassNameProperty, "Button")))
    $control = Wait-For $until "button named $Name" {
      $found = $window.FindFirst($scope::Descendants, $button)
      if ($found -and $found.Current.IsEnabled) { $found }
    }
    # A button tells its dialog that it was pressed. The message that clicks the button itself is lost while another
    # window is the active one.
    $handle = [IntPtr]$control.Current.NativeWindowHandle
    if (-not [Native.Window]::PostMessage([Native.Window]::GetParent($handle), 0x0111, [IntPtr][Native.Window]::GetDlgCtrlID($handle), $handle)) { throw "The press of $Name wasn't sent" }
  }
  "read" {
    $byName = New-Object System.Windows.Automation.PropertyCondition($element::NameProperty, $Name)
    $said = Wait-For $until "text $Name" {
      if (-not $window.FindFirst($scope::Descendants, $byName)) { return }
      $lines = foreach ($item in $window.FindAll($scope::Descendants, [System.Windows.Automation.Condition]::TrueCondition)) {
        $toggle = $null
        $state = if ($item.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$toggle)) { " [$($toggle.Current.ToggleState)]" }
        if ($item.Current.Name) { "$($item.Current.Name)$state" }
      }
      @{ Lines = $lines }
    }
    $said.Lines
  }
  "save" {
    # A window can hold its text before it has drawn it.
    Start-Sleep -Seconds 1
    $handle = [IntPtr]$window.Current.NativeWindowHandle
    $bounds = New-Object Native.Window+Rectangle
    [void][Native.Window]::GetWindowRect($handle, [ref]$bounds)
    $image = New-Object System.Drawing.Bitmap(($bounds.Right - $bounds.Left), ($bounds.Bottom - $bounds.Top))
    $canvas = [System.Drawing.Graphics]::FromImage($image)
    $device = $canvas.GetHdc()
    # 2 also copies what the graphics card drew.
    [void][Native.Window]::PrintWindow($handle, $device, 2)
    $canvas.ReleaseHdc($device)
    $image.Save($File)
  }
  "close" {
    [void][Native.Window]::PostMessage([IntPtr]$window.Current.NativeWindowHandle, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)
  }
}
