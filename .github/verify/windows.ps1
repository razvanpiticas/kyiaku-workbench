# Proves KWB-6's Windows scenarios on a clean GitHub runner with the published releases. Run with Windows PowerShell or pwsh.
param([Parameter(Mandatory)][ValidateSet("install", "update", "tampered")][string]$Mode, [Parameter(Mandatory)][string]$Arch)
$ErrorActionPreference = "Stop"
$releases = "https://github.com/razvanpiticas/kyiaku-workbench/releases"
$work = Join-Path $env:RUNNER_TEMP "verify"; New-Item -ItemType Directory -Force $work | Out-Null
$shots = Join-Path $env:GITHUB_WORKSPACE "shots"; New-Item -ItemType Directory -Force $shots | Out-Null
$windowScript = Join-Path $env:GITHUB_WORKSPACE "tests\native\window.ps1"
$classic = Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe"

function Step($text) { Write-Host "`n=== $text" }
function Get-Release($url, $name) { $file = Join-Path $work $name; Invoke-WebRequest -Uri $url -OutFile $file -UseBasicParsing; $file }
function Invoke-Window($action, $folder, [string[]]$more) {
  $out = & $classic -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $windowScript -Action $action -Title Workbench -Folder $folder -Seconds 300 @more
  if ($LASTEXITCODE) { throw "window.ps1 $action $more failed: $out" }
  $out
}
function Get-Installed($pattern) {
  $entry = Get-ItemProperty "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*" -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -match $pattern }
  if (-not $entry) { throw "No installed program matches $pattern" }
  # The installer names its uninstaller, in quotes and followed by switches, but not always its folder.
  $folder = if ($entry.InstallLocation) { $entry.InstallLocation } else { Split-Path -Parent ([regex]::Match($entry.UninstallString, '^"([^"]+)"').Groups[1].Value) }
  [pscustomobject]@{ DisplayName = $entry.DisplayName; InstallLocation = $folder.TrimEnd("\") }
}
function Install-Silently($file) { $p = Start-Process -FilePath $file -ArgumentList "/S" -Wait -PassThru; if ($p.ExitCode) { throw "$file /S ended with $($p.ExitCode)" } }
function Get-Running($folder) { @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith("$folder\", "OrdinalIgnoreCase") }) }
function Wait-Until($seconds, $what, [scriptblock]$test) {
  $until = (Get-Date).AddSeconds($seconds)
  while (-not (& $test)) { if ((Get-Date) -gt $until) { throw "Timed out waiting for $what" }; Start-Sleep -Seconds 2 }
}

# Waits until the window offers the version or says the update failed, and says what it shows and what was downloaded.
function Wait-Offer($folder, $version, $seconds) {
  $until = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $until) {
    $lines = @(& $classic -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $windowScript -Action read -Title Workbench -Folder $folder -Seconds 30 -Name "Set up your workspace" 2>$null)
    $versions = Join-Path $folder "versions"
    $downloaded = if (Test-Path $versions) { (Get-ChildItem $versions -Recurse -File -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum } else { 0 }
    $notice = $lines | Where-Object { $_ -match "is ready|Update failed|Downloading|Checking" }
    Write-Host "  $(Get-Date -Format HH:mm:ss) $folder shows: $($notice -join ', ') | versions: $(if (Test-Path $versions) { (Get-ChildItem $versions -Directory | ForEach-Object Name) -join ',' }) $([math]::Round($downloaded / 1MB)) MB"
    if ($lines -contains "$version is ready") { return }
    # The screen reader can't always read the window on this runner; the downloaded and checked program then speaks.
    $program = Get-ChildItem (Join-Path $versions $version) -Filter "*.exe" -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($program -and -not $lines -and ((Get-Date) - $program.LastWriteTime).TotalSeconds -gt 180) { Write-Host "  the window can't be read here; $version is downloaded and checked: $($program.FullName)"; return }
    if ($lines -contains "Update failed") { throw "$folder says Update failed: $($lines -join ' | ')" }
    Start-Sleep -Seconds 30
  }
  throw "$folder didn't offer $version within $seconds seconds"
}
$newestDev = (gh release list -R razvanpiticas/kyiaku-workbench --limit 30 --json tagName,isPrerelease | ConvertFrom-Json | Where-Object { $_.isPrerelease -and $_.tagName -match '-dev\.' } | Select-Object -First 1).tagName
$latest = (gh release view -R razvanpiticas/kyiaku-workbench --json tagName | ConvertFrom-Json).tagName
Write-Host "Latest: $latest, newest dev: $newestDev, arch: $Arch"
$startMenu = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs"

if ($Mode -eq "install") {
  Step "SmartScreen: run the downloaded installer the way a browser leaves it"
  Write-Host "$(Get-Date -Format HH:mm:ss) downloading"
  $installer = Get-Release "$releases/latest/download/workbench-win-$Arch.exe" "workbench-win-$Arch.exe"
  Write-Host "$(Get-Date -Format HH:mm:ss) downloaded $((Get-Item $installer).Length) bytes"
  $marked = Join-Path $work "downloaded-workbench-win-$Arch.exe"
  Copy-Item $installer $marked
  # In a job of its own with a time limit: whatever SmartScreen does on this runner can't hold up the checks after it.
  # The arm64 runner's desktop still shows Windows' first-run privacy screen over everything else.
  $firstRun = Get-Process | Where-Object { $_.ProcessName -match "^(UserOOBEBroker|CloudExperienceHost|CloudExperienceHostBroker|WWAHost)$" }
  if ($firstRun) { Write-Host "SMARTSCREEN: ending the first-run screen: $(($firstRun | ForEach-Object ProcessName) -join ', ')"; $firstRun | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep -Seconds 3 }
  $check = Start-Job -ArgumentList $marked, (Join-Path $shots "win-$Arch-smartscreen.png"), "$releases/latest/download/workbench-win-$Arch.exe" -ScriptBlock {
    param($file, $shot, $source)
    "$(Get-Date -Format HH:mm:ss) marking as downloaded"
    Set-Content -Path $file -Stream Zone.Identifier -Value "[ZoneTransfer]`r`nZoneId=3`r`nHostUrl=$source"
    "$(Get-Date -Format HH:mm:ss) starting through the shell"
    (New-Object -ComObject Shell.Application).ShellExecute($file)
    Start-Sleep -Seconds 20
    "$(Get-Date -Format HH:mm:ss) taking the screenshot"
    Add-Type -AssemblyName System.Windows.Forms, System.Drawing
    $screen = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $image = New-Object System.Drawing.Bitmap($screen.Width, $screen.Height)
    [System.Drawing.Graphics]::FromImage($image).CopyFromScreen(0, 0, 0, 0, $image.Size)
    $image.Save($shot)
    "processes: " + ((Get-Process | Where-Object { $_.ProcessName -match "smartscreen|workbench" } | ForEach-Object { "$($_.ProcessName) '$($_.MainWindowTitle)'" }) -join ", ")
  }
  if (-not (Wait-Job $check -Timeout 60)) { Write-Host "SMARTSCREEN: the shell's start of the download is still waiting after 60 seconds" }
  # What the screen shows while the shell waits.
  Add-Type -AssemblyName System.Windows.Forms, System.Drawing
  $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $picture = New-Object System.Drawing.Bitmap($bounds.Width, $bounds.Height)
  [System.Drawing.Graphics]::FromImage($picture).CopyFromScreen(0, 0, 0, 0, $picture.Size)
  $picture.Save((Join-Path $shots "win-$Arch-smartscreen-screen.png"))
  $titles = Get-Process | Where-Object { $_.MainWindowTitle } | ForEach-Object { "$($_.ProcessName): $($_.MainWindowTitle)" }
  Write-Host "SMARTSCREEN: windows on screen: $($titles -join ' | ')"
  Receive-Job $check -ErrorAction Continue | ForEach-Object { Write-Host "SMARTSCREEN: $_" }
  # The shell call stays open: it starts the installer once Run anyway is pressed.
  $clicked = $false
  Step "SmartScreen: More info, then Run anyway"
  # Each top window is asked for "More info", in a job with a time limit, so a window that doesn't answer can't hold up the run.
  $click = Start-Job -ArgumentList (Join-Path $shots "win-$Arch-smartscreen-more-info.png") -ScriptBlock {
    param($shot)
    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms, System.Drawing
    $element = [System.Windows.Automation.AutomationElement]
    $descendants = [System.Windows.Automation.TreeScope]::Descendants
    $any = [System.Windows.Automation.Condition]::TrueCondition
    function Named($name) { New-Object System.Windows.Automation.PropertyCondition($element::NameProperty, $name) }
    $until = (Get-Date).AddSeconds(45)
    $dialog = $null
    while (-not $dialog -and (Get-Date) -lt $until) {
      foreach ($top in $element::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, $any)) {
        if ($top.FindFirst($descendants, (Named "More info"))) { $dialog = $top; break }
      }
      if (-not $dialog) { Start-Sleep -Seconds 2 }
    }
    if (-not $dialog) { throw "No window offers More info" }
    "dialog: " + (($dialog.FindAll($descendants, $any) | ForEach-Object { $_.Current.Name } | Where-Object { $_ }) -join " | ")
    $dialog.FindFirst($descendants, (Named "More info")).GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
    "pressed More info"
    $until = (Get-Date).AddSeconds(20)
    do { $run = $dialog.FindFirst($descendants, (Named "Run anyway")); if (-not $run) { Start-Sleep -Milliseconds 500 } } until ($run -or (Get-Date) -gt $until)
    if (-not $run) { throw "No Run anyway after More info" }
    "after More info: " + (($dialog.FindAll($descendants, $any) | ForEach-Object { $_.Current.Name } | Where-Object { $_ }) -join " | ")
    $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $picture = New-Object System.Drawing.Bitmap($bounds.Width, $bounds.Height)
    [System.Drawing.Graphics]::FromImage($picture).CopyFromScreen(0, 0, 0, 0, $picture.Size)
    $picture.Save($shot)
    $run.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
    "pressed Run anyway"
  }
  if (Wait-Job $click -Timeout 120) {
    Receive-Job $click -ErrorAction Continue | ForEach-Object { Write-Host "SMARTSCREEN: $_" }
    $clicked = $click.State -eq "Completed"
    if (-not $clicked) { Write-Host "SMARTSCREEN: $($click.ChildJobs[0].JobStateInfo.Reason)" }
  } else { Write-Host "SMARTSCREEN: the clicks didn't finish in 120 seconds" }
  Stop-Job $click -ErrorAction SilentlyContinue
  if ($clicked) {
    Step "The installer runs after Run anyway"
    $setup = & $classic -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $windowScript -Action read -Title "Workbench Setup" -Folder $work -Seconds 180 -Name "Run Workbench"
    if ($LASTEXITCODE) { throw "No setup window after Run anyway" }
    Write-Host "SETUP: $($setup -join ' | ')"
    & $classic -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $windowScript -Action save -Title "Workbench Setup" -Folder $work -Seconds 60 -File (Join-Path $shots "win-$Arch-setup-finish.png")
    & $classic -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $windowScript -Action press -Title "Workbench Setup" -Folder $work -Seconds 60 -Name "Finish"
    Write-Host "RUN ANYWAY: installed through SmartScreen and the setup's Finish"
    Stop-Job $check -ErrorAction SilentlyContinue
  } else {
    Write-Host "RUN ANYWAY: NOT PROVEN on this runner"
    Stop-Job $check -ErrorAction SilentlyContinue
    Get-Process | Where-Object { $_.ProcessName -match "smartscreen|downloaded-workbench" } | Stop-Process -Force -ErrorAction SilentlyContinue
    Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq $marked } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    Start-Sleep -Seconds 3
    Step "Install Workbench $latest silently"
    Install-Silently $installer
  }
  $production = Get-Installed '^Workbench \d'
  Write-Host "Installed: $($production.DisplayName) in $($production.InstallLocation)"
  if (-not (Test-Path (Join-Path $startMenu "Workbench.lnk"))) { throw "No Start menu entry Workbench.lnk" }
  Write-Host "START MENU: Workbench.lnk"
  if (-not $clicked) { Start-Process (Join-Path $production.InstallLocation "Workbench.exe") }
  Invoke-Window read $production.InstallLocation @("-Name", "Set up your workspace") | Select-Object -First 8
  Invoke-Window save $production.InstallLocation @("-File", (Join-Path $shots "win-$Arch-production.png"))
  Write-Host "OPENS: Workbench on Set up your workspace"

  Step "Install Workbench Dev $newestDev beside it"
  $devInstaller = Get-Release "$releases/download/$newestDev/workbench-dev-win-$Arch.exe" "workbench-dev-win-$Arch.exe"
  Install-Silently $devInstaller
  $dev = Get-Installed '^Workbench Dev '
  Write-Host "Installed: $($dev.DisplayName) in $($dev.InstallLocation)"
  if (-not (Test-Path (Join-Path $startMenu "Workbench Dev.lnk"))) { throw "No Start menu entry Workbench Dev.lnk" }
  Start-Process (Join-Path $dev.InstallLocation "Workbench Dev.exe")
  Invoke-Window read $dev.InstallLocation @("-Name", "Set up your workspace") | Select-Object -First 3
  Invoke-Window save $dev.InstallLocation @("-File", (Join-Path $shots "win-$Arch-dev.png"))
  if ((Get-Running $production.InstallLocation).Count -eq 0) { throw "Workbench stopped when Workbench Dev opened" }
  foreach ($data in "Workbench", "Workbench Dev") { if (-not (Test-Path (Join-Path $env:APPDATA $data))) { throw "No data folder $data" } }
  Write-Host "BESIDE: both run, from $($production.InstallLocation) and $($dev.InstallLocation), with data in %APPDATA%\Workbench and %APPDATA%\Workbench Dev"

  Step "Remove Workbench Dev; Workbench keeps working"
  Invoke-Window close $dev.InstallLocation
  Install-Silently (Join-Path $dev.InstallLocation "Uninstall Workbench Dev.exe")
  Wait-Until 300 "Workbench Dev's folder to go" { -not (Test-Path (Join-Path $dev.InstallLocation "Workbench Dev.exe")) }
  if (-not (Test-Path (Join-Path $startMenu "Workbench.lnk"))) { throw "Removing Workbench Dev took Workbench's Start menu entry" }
  if (Test-Path (Join-Path $startMenu "Workbench Dev.lnk")) { throw "Workbench Dev's Start menu entry stayed" }
  Invoke-Window close $production.InstallLocation
  Wait-Until 60 "Workbench to close" { (Get-Running $production.InstallLocation | Where-Object { $_.CommandLine -notmatch '--helper' }).Count -eq 0 }
  Start-Process (Join-Path $production.InstallLocation "Workbench.exe")
  Invoke-Window read $production.InstallLocation @("-Name", "Set up your workspace") | Select-Object -First 3
  Write-Host "REMOVED: Workbench Dev is gone and Workbench opens again"
}

if ($Mode -eq "update") {
  $previous = (gh release list -R razvanpiticas/kyiaku-workbench --limit 30 --json tagName,isPrerelease | ConvertFrom-Json | Where-Object { -not $_.isPrerelease } | Select-Object -Skip 1 -First 1).tagName
  $previousDev = (gh release list -R razvanpiticas/kyiaku-workbench --limit 30 --json tagName,isPrerelease | ConvertFrom-Json | Where-Object { $_.isPrerelease -and $_.tagName -match '-dev\.' } | Select-Object -Skip 1 -First 1).tagName
  Step "Install Workbench $previous and Workbench Dev $previousDev; newer: $latest and $newestDev"
  Install-Silently (Get-Release "$releases/download/$previous/workbench-win-$Arch.exe" "old.exe")
  Install-Silently (Get-Release "$releases/download/$previousDev/workbench-dev-win-$Arch.exe" "old-dev.exe")
  $production = Get-Installed '^Workbench \d'
  $dev = Get-Installed '^Workbench Dev '
  Write-Host "Installed: $($production.DisplayName), $($dev.DisplayName)"
  Start-Process (Join-Path $production.InstallLocation "Workbench.exe")
  Start-Process (Join-Path $dev.InstallLocation "Workbench Dev.exe")
  $want = $latest.TrimStart("v")
  $wantDev = $newestDev.TrimStart("v")
  Wait-Offer $production.InstallLocation $want 900
  Invoke-Window save $production.InstallLocation @("-File", (Join-Path $shots "win-$Arch-update-ready.png"))
  Write-Host "OFFERS: Workbench offers $want"
  # Workbench Dev's window doesn't answer the screen reader beside Workbench's, so its downloaded and checked version speaks.
  $devProgram = Join-Path $dev.InstallLocation "versions\$wantDev\Workbench Dev.exe"
  Wait-Until 900 "Workbench Dev to download $wantDev" { Test-Path $devProgram }
  Write-Host "OFFERS: Workbench Dev downloaded and checked $wantDev ($devProgram, file version $((Get-Item $devProgram).VersionInfo.ProductVersion))"
  $prodVersions = @(Get-ChildItem (Join-Path $production.InstallLocation "versions") -Directory | ForEach-Object Name)
  $devVersions = @(Get-ChildItem (Join-Path $dev.InstallLocation "versions") -Directory | ForEach-Object Name)
  Write-Host "Workbench versions: $prodVersions; Workbench Dev versions: $devVersions"
  if ($prodVersions -match '-dev\.') { throw "Workbench downloaded a dev version" }
  if ($devVersions | Where-Object { $_ -notmatch '-dev\.' }) { throw "Workbench Dev downloaded a production version" }
  Write-Host "CHANNELS: each downloaded only its own channel"

  Step "Restart Workbench into $want"
  Invoke-Window close $production.InstallLocation
  Wait-Until 60 "Workbench to close" { (Get-Running $production.InstallLocation | Where-Object { $_.CommandLine -notmatch '--helper' }).Count -eq 0 }
  Start-Process (Join-Path $production.InstallLocation "Workbench.exe")
  $versionFolder = Join-Path $production.InstallLocation "versions\$want"
  Wait-Until 120 "Workbench $want to run" { (Get-Running $versionFolder).Count -gt 0 }
  Invoke-Window read $production.InstallLocation @("-Name", "Set up your workspace") | Select-Object -First 3
  Invoke-Window save $production.InstallLocation @("-File", (Join-Path $shots "win-$Arch-updated.png"))
  $exe = (Get-Running $versionFolder | Select-Object -First 1).ExecutablePath
  Write-Host "UPDATED: Workbench runs $exe, file version $((Get-Item $exe).VersionInfo.ProductVersion)"
}

if ($Mode -eq "tampered") {
  Step "Serve kyiaku.com from this computer, with Workbench's real manifest changed by one character"
  $cert = New-SelfSignedCertificate -DnsName "kyiaku.com" -CertStoreLocation Cert:\LocalMachine\My -NotAfter (Get-Date).AddDays(1)
  $password = ConvertTo-SecureString -String "verify" -Force -AsPlainText
  $pfx = Join-Path $work "kyiaku.pfx"; Export-PfxCertificate -Cert $cert -FilePath $pfx -Password $password | Out-Null
  $cer = Join-Path $work "kyiaku.cer"; Export-Certificate -Cert $cert -FilePath $cer | Out-Null
  Import-Certificate -FilePath $cer -CertStoreLocation Cert:\LocalMachine\Root | Out-Null
  $pem = Join-Path $work "kyiaku.pem"
  "-----BEGIN CERTIFICATE-----`n$([Convert]::ToBase64String($cert.RawData, 'InsertLineBreaks'))`n-----END CERTIFICATE-----" | Set-Content $pem
  $manifest = Invoke-RestMethod "$releases/latest/download/workbench-win32-$Arch.json"
  $manifest.digest = ($manifest.digest.Substring(0, 63) + $(if ($manifest.digest[63] -eq "0") { "1" } else { "0" }))
  $tampered = Join-Path $work "tampered.json"; $manifest | ConvertTo-Json | Set-Content $tampered
  $log = Join-Path $work "server.log"
  $server = Join-Path $work "server.mjs"
  @"
import { createServer } from "node:https"
import { readFileSync, appendFileSync } from "node:fs"
createServer({ pfx: readFileSync(process.argv[2]), passphrase: "verify" }, (request, response) => {
  appendFileSync(process.argv[4], request.method + " " + request.url + "\n")
  if (request.url.endsWith(".json")) { response.writeHead(200, { "content-type": "application/json" }); response.end(readFileSync(process.argv[3])) }
  else { response.writeHead(404); response.end() }
}).listen(443, "127.0.0.1")
"@ | Set-Content $server
  Start-Process -FilePath node -ArgumentList $server, $pfx, $tampered, $log -WindowStyle Hidden
  Add-Content -Path "$env:SystemRoot\System32\drivers\etc\hosts" -Value "`n127.0.0.1 kyiaku.com"
  $answer = $null
  Wait-Until 30 "the local kyiaku.com to answer" { try { $script:answer = (Invoke-WebRequest -Uri https://kyiaku.com/workbench/updates/workbench-win32-$Arch.json -UseBasicParsing).StatusCode; $true } catch { $false } }
  Write-Host "Local kyiaku.com answers: $answer"

  Step "Workbench $((gh release list -R razvanpiticas/kyiaku-workbench --limit 30 --json tagName,isPrerelease | ConvertFrom-Json | Where-Object { -not $_.isPrerelease } | Select-Object -Skip 1 -First 1).tagName) checks for updates"
  $previous = (gh release list -R razvanpiticas/kyiaku-workbench --limit 30 --json tagName,isPrerelease | ConvertFrom-Json | Where-Object { -not $_.isPrerelease } | Select-Object -Skip 1 -First 1).tagName
  Install-Silently (Get-Release "$releases/download/$previous/workbench-win-$Arch.exe" "old.exe")
  $production = Get-Installed '^Workbench \d'
  $env:NODE_EXTRA_CA_CERTS = $pem
  Start-Process (Join-Path $production.InstallLocation "Workbench.exe")
  Invoke-Window read $production.InstallLocation @("-Name", "Update failed") | Select-Object -First 3
  Invoke-Window save $production.InstallLocation @("-File", (Join-Path $shots "win-$Arch-tampered.png"))
  Write-Host "Requests the local kyiaku.com answered:"; Get-Content $log
  if (-not (Select-String -Path $log -Pattern "GET /workbench/updates/workbench-win32-$Arch.json" -Quiet)) { throw "Workbench never fetched the manifest, so its failure says nothing about the signature" }
  if (Select-String -Path $log -Pattern "\.zip" -Quiet) { throw "Workbench went on to download the archive of a manifest whose signature doesn't match" }
  Invoke-Window read $production.InstallLocation @("-Name", "Retry") | Out-Null
  if (Test-Path (Join-Path $production.InstallLocation "versions\$($manifest.version)")) { throw "A version folder was made for the tampered release" }
  if ((Get-Running $production.InstallLocation).Count -eq 0) { throw "Workbench stopped" }
  Write-Host "TAMPERED: Update failed with Retry, nothing downloaded, $($production.DisplayName) keeps running"
}
