# Looks again and again until the look finds something. Any window on the screen can close or fail in the middle of
# a look, so an error only counts when there is no time left.
function Wait-For([datetime]$Until, [string]$What, [scriptblock]$Look) {
  $problem = ""
  while ((Get-Date) -lt $Until) {
    try {
      $found = & $Look
      if ($found) { return $found }
      $problem = ""
    } catch {
      $problem = ": $_"
    }
    Start-Sleep -Milliseconds 250
  }
  throw "No $What$problem"
}
