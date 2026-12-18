# Reads and presses controls of one named window, the way a screen reader does.
param(
  [Parameter(Mandatory)][ValidateSet("press", "read", "save", "close")][string]$Action,
  [Parameter(Mandatory)][string]$Title,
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
[DllImport("user32.dll")] public static extern bool GetWindowRect(System.IntPtr window, out Rectangle bounds);
public struct Rectangle { public int Left, Top, Right, Bottom; }
'@
[void][Native.Window]::SetProcessDPIAware()
$scope = [System.Windows.Automation.TreeScope]
$element = [System.Windows.Automation.AutomationElement]
$until = (Get-Date).AddSeconds($Seconds)

function Wait-For([scriptblock]$Find, [string]$What) {
  while ((Get-Date) -lt $until) {
    $found = & $Find
    if ($found) { return $found }
    Start-Sleep -Milliseconds 250
  }
  throw "No $What"
}

# The installer's title ends with a space, so names are compared without the space around them.
$window = Wait-For {
  $element::RootElement.FindAll($scope::Children, [System.Windows.Automation.Condition]::TrueCondition) |
    Where-Object { $_.Current.Name.Trim() -eq $Title } | Select-Object -First 1
} "window named $Title"

switch ($Action) {
  "press" {
    $byName = New-Object System.Windows.Automation.PropertyCondition($element::NameProperty, $Name)
    $control = Wait-For {
      $found = $window.FindFirst($scope::Descendants, $byName)
      if ($found -and $found.Current.IsEnabled) { $found }
    } "control named $Name"
    # Installer buttons are plain Windows controls, which take a click as a message.
    [void][Native.Window]::PostMessage([IntPtr]$control.Current.NativeWindowHandle, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero)
  }
  "read" {
    if ($Name) {
      $byName = New-Object System.Windows.Automation.PropertyCondition($element::NameProperty, $Name)
      [void](Wait-For { $window.FindFirst($scope::Descendants, $byName) } "text $Name")
    }
    $all = $window.FindAll($scope::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
    foreach ($item in $all) {
      $toggle = $null
      $state = if ($item.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$toggle)) { " [$($toggle.Current.ToggleState)]" }
      if ($item.Current.Name) { "$($item.Current.Name)$state" }
    }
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
