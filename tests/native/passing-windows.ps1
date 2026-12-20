# Opens and closes small windows outside of the screen until it is stopped. They never take the focus.
$ErrorActionPreference = "Stop"
Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing -TypeDefinition @'
public class PassingWindow : System.Windows.Forms.Form {
  public PassingWindow() {
    Text = "Passing window";
    ShowInTaskbar = false;
    StartPosition = System.Windows.Forms.FormStartPosition.Manual;
    Location = new System.Drawing.Point(-30000, -30000);
  }
  protected override bool ShowWithoutActivation { get { return true; } }
}
'@
while ($true) {
  $window = New-Object PassingWindow
  $window.Show()
  for ($turn = 0; $turn -lt 5; $turn++) {
    [System.Windows.Forms.Application]::DoEvents()
    Start-Sleep -Milliseconds 5
  }
  $window.Dispose()
  "passed"
}
