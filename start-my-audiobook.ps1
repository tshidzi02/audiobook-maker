# Starts the server and the website in two windows, then opens the browser.
$project = $PSScriptRoot

# When Windows PowerShell is opened from a PowerShell 7 / VS Code terminal it can
# miss some built-in commands. Resetting the module path fixes that.
if ($PSVersionTable.PSEdition -ne 'Core') {
  $paths = @(
    (Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'WindowsPowerShell\Modules'),
    [Environment]::GetEnvironmentVariable('PSModulePath', 'Machine'),
    (Join-Path $PSHOME 'Modules')
  ) | Where-Object { $_ }
  $env:PSModulePath = $paths -join ';'
}

function Get-Hash($path) {
  $sha = [System.Security.Cryptography.SHA256]::Create()
  $stream = [System.IO.File]::OpenRead($path)
  try { return [BitConverter]::ToString($sha.ComputeHash($stream)) } finally { $stream.Dispose(); $sha.Dispose() }
}

function Stop-Port($port) {
  $ids = @()
  try {
    $ids = @(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction Stop | ForEach-Object { $_.OwningProcess })
  } catch {
    # Fallback that works everywhere
    foreach ($line in (netstat -ano)) {
      $p = @($line.Trim() -split '\s+')
      if ($p.Count -ge 5 -and $p[3] -eq 'LISTENING' -and $p[1] -match ":$port$") { $ids += $p[4] }
    }
  }
  foreach ($id in ($ids | Select-Object -Unique)) {
    if ($id -and [int]$id -ne 0) { Stop-Process -Id ([int]$id) -Force -ErrorAction SilentlyContinue }
  }
}
foreach ($port in 8790, 5180) { Stop-Port $port }
Start-Process powershell -ArgumentList '-NoExit', '-Command', "`$host.UI.RawUI.WindowTitle = 'My Audiobook SERVER'; Set-Location '$project\server'; npm run dev"
Start-Sleep -Seconds 2
Start-Process powershell -ArgumentList '-NoExit', '-Command', "`$host.UI.RawUI.WindowTitle = 'My Audiobook CLIENT'; Set-Location '$project\client'; npm run dev"
Write-Host ''
Write-Host '  Two windows opened: My Audiobook SERVER and My Audiobook CLIENT.' -ForegroundColor Green
Write-Host '  Your browser opens http://localhost:5180 by itself in a few seconds.' -ForegroundColor Green
Write-Host '  To stop the app, close those two windows.' -ForegroundColor Gray
Start-Sleep -Seconds 4
