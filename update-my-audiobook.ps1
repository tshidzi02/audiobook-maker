# ============================================================
#  My Audiobook: one-click updater
#  Finds the newest my-audiobook*.zip in your Downloads folder,
#  backs up your current code, copies the new files in,
#  installs packages if they changed, and restarts the server
#  + client in two new windows.
#  Keep this file in your my-audiobook folder.
# ============================================================
$ErrorActionPreference = 'Stop'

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
$project = $PSScriptRoot
$downloads = Join-Path $env:USERPROFILE 'Downloads'
$appName = 'My Audiobook'
$zipPattern = 'my-audiobook*.zip'
$serverPort = 8790
$clientPort = 5180

function Say($text, $colour = 'White') { Write-Host $text -ForegroundColor $colour }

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

Say ''
Say '  MY AUDIOBOOK UPDATER' 'Magenta'
Say '  --------------------' 'Magenta'

# 1. Is this the my-audiobook folder?
if (-not (Test-Path (Join-Path $project 'client')) -or -not (Test-Path (Join-Path $project 'server'))) {
  Say "  This file must sit in your my-audiobook folder (next to the client and server folders)." 'Red'
  Say "  It is in: $project" 'Red'
  Read-Host '  Press Enter to close'
  exit 1
}

# 2. List the update zips in Downloads (newest first) and let you choose
$zips = @(Get-ChildItem -Path $downloads -Filter $zipPattern -File -ErrorAction SilentlyContinue |
  Sort-Object LastWriteTime -Descending | Select-Object -First 9)
if ($zips.Count -eq 0) {
  Say "  No update found. Download the my-audiobook ... .zip from Claude into your Downloads folder first." 'Yellow'
  Read-Host '  Press Enter to close'
  exit 1
}

$lastFile = Join-Path $project '.last-update'
$last = ''
if (Test-Path $lastFile) { $last = (Get-Content $lastFile -Raw).Trim() }

Say ''
Say '  Updates in your Downloads folder (newest first):' 'Cyan'
Say ''
for ($i = 0; $i -lt $zips.Count; $i++) {
  $z = $zips[$i]
  $tag = ''
  if ($i -eq 0) { $tag = '   <- NEWEST' }
  if ($last -eq "$($z.Name)|$($z.LastWriteTime.ToString('s'))") { $tag += '   (already installed)' }
  Say ("   [{0}]  {1}   ({2}){3}" -f ($i + 1), $z.Name, $z.LastWriteTime.ToString('dd MMM, HH:mm'), $tag) 'White'
}
Say ''
$pick = Read-Host '  Type the NUMBER of the update to install and press Enter (just Enter = [1] newest)'
$n = 1
if ($pick -match '^\s*(\d+)\s*$') { $n = [int]$Matches[1] }
if ($n -lt 1 -or $n -gt $zips.Count) {
  Say "  There is no number $n in the list. Nothing was changed." 'Red'
  Read-Host '  Press Enter to close'
  exit 1
}
$zip = $zips[$n - 1]
$stamp = "$($zip.Name)|$($zip.LastWriteTime.ToString('s'))"
Say ''
Say "  Installing:  $($zip.Name)" 'Green'
Say ''

# 3. Unzip into a temporary folder
$temp = Join-Path $env:TEMP ("my-audiobook-update-" + (Get-Date -Format 'yyyyMMdd-HHmmss'))
New-Item -ItemType Directory -Force -Path $temp | Out-Null
tar -xf $zip.FullName -C $temp

# The zip may hold client/server at the top, or inside one folder
$root = $temp
if (-not (Test-Path (Join-Path $root 'client')) -and -not (Test-Path (Join-Path $root 'server'))) {
  $inner = Get-ChildItem $temp -Directory | Where-Object { (Test-Path (Join-Path $_.FullName 'client')) -or (Test-Path (Join-Path $_.FullName 'server')) } | Select-Object -First 1
  if ($inner) { $root = $inner.FullName }
}
if (-not (Test-Path (Join-Path $root 'client')) -and -not (Test-Path (Join-Path $root 'server'))) {
  Say '  This zip has no client or server folder, so there is nothing to install.' 'Red'
  Read-Host '  Press Enter to close'
  exit 1
}
$root = (Resolve-Path $root).Path.TrimEnd('\')

# 4. Work out which files to copy.
#    Everything in client\ and server\, plus the helper files next to them.
#    Your keys (server\.env), your Firebase project (.firebaserc), your books
#    (server\data) and installed packages (node_modules) are never touched.
$newFiles = @()
foreach ($f in (Get-ChildItem $root -Recurse -File -Force)) {
  $rel = $f.FullName.Substring($root.Length + 1)
  $isAppFile = $rel -match '^(client|server)\\'
  $isRootFile = $rel -notmatch '\\'
  if (-not ($isAppFile -or $isRootFile)) { continue }
  if ($rel -match '(^|\\)node_modules\\' -or $rel -match '^server\\data\\' -or $rel -match '^client\\dist\\') { continue }
  if ($rel -match '(^|\\)\.env$' -or $rel -eq '.firebaserc' -or $rel -eq '.last-update') { continue }
  $newFiles += [pscustomobject]@{ Source = $f.FullName; Rel = $rel }
}

# Did the package lists change? (then we need "npm install")
$needInstall = @{}
foreach ($part in 'server', 'client') {
  $newPkg = Join-Path $root "$part\package.json"
  $oldPkg = Join-Path $project "$part\package.json"
  $needInstall[$part] = $false
  if (Test-Path $newPkg) {
    if (-not (Test-Path $oldPkg) -or -not (Test-Path (Join-Path $project "$part\node_modules"))) { $needInstall[$part] = $true }
    elseif ((Get-Hash $newPkg) -ne (Get-Hash $oldPkg)) { $needInstall[$part] = $true }
  } elseif (-not (Test-Path (Join-Path $project "$part\node_modules"))) { $needInstall[$part] = $true }
}

# 5. Back up every file that is about to be replaced
$backup = Join-Path $project ("backups\" + (Get-Date -Format 'yyyy-MM-dd_HH-mm'))
$replaced = 0
$added = 0
$same = 0
foreach ($f in $newFiles) {
  $target = Join-Path $project $f.Rel
  if (Test-Path $target) {
    if ((Get-Hash $target) -eq (Get-Hash $f.Source)) { $same++; continue }
    $copy = Join-Path $backup $f.Rel
    New-Item -ItemType Directory -Force -Path (Split-Path $copy) | Out-Null
    Copy-Item $target $copy -Force
    $replaced++
  } else { $added++ }
}

# 6. Stop the running app (server port 8790, client port 5180)
Say '  Stopping the app...' 'Gray'
foreach ($port in $serverPort, $clientPort) { Stop-Port $port }
Start-Sleep -Seconds 1

# 7. Copy the new files in
foreach ($f in $newFiles) {
  $target = Join-Path $project $f.Rel
  New-Item -ItemType Directory -Force -Path (Split-Path $target) | Out-Null
  Copy-Item -Path $f.Source -Destination $target -Force
}
Set-Content -Path $lastFile -Value $stamp

# First time? Make the settings file from the example
$envFile = Join-Path $project 'server\.env'
if (-not (Test-Path $envFile) -and (Test-Path (Join-Path $project 'server\.env.example'))) {
  Copy-Item (Join-Path $project 'server\.env.example') $envFile
  Say '  Made server\.env for your API keys. Open it in VS Code and paste your keys.' 'Yellow'
}

# 8. New packages? (only when package.json changed or packages are missing)
foreach ($part in 'server', 'client') {
  if ($needInstall[$part]) {
    Say "  Installing packages for $part (this can take a minute)..." 'Gray'
    Push-Location (Join-Path $project $part)
    npm install
    Pop-Location
  } else {
    Say "  Packages for $part are up to date." 'DarkGray'
  }
}

# 9. Start the server and the client again, each in its own window
Start-Process powershell -ArgumentList '-NoExit', '-Command', "`$host.UI.RawUI.WindowTitle = '$appName SERVER'; Set-Location '$project\server'; npm run dev"
Start-Sleep -Seconds 2
Start-Process powershell -ArgumentList '-NoExit', '-Command', "`$host.UI.RawUI.WindowTitle = '$appName CLIENT'; Set-Location '$project\client'; npm run dev"

Remove-Item $temp -Recurse -Force -ErrorAction SilentlyContinue

Say ''
Say '  DONE! The update is installed.' 'Green'
Say "  $replaced files replaced, $added new files added, $same unchanged." 'Green'
if ($replaced -gt 0) { Say "  Your old files are saved in: backups\$(Split-Path $backup -Leaf)" 'Gray' }
Say ''
Say "  Two new windows opened: $appName SERVER and $appName CLIENT." 'White'
Say "  Wait until the SERVER window says `"My Audiobook server running`", then refresh the app in your browser." 'White'
Say "  The app is at http://localhost:$clientPort" 'White'
Say ''
Read-Host '  Press Enter to close this window'
