# ============================================================
#  My Audiobook: first-time setup
#  Checks Node.js, installs packages, creates server\.env for
#  your API keys, then starts the app.
# ============================================================
$ErrorActionPreference = 'Stop'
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
function Say($text, $colour = 'White') { Write-Host $text -ForegroundColor $colour }

Say ''
Say '  MY AUDIOBOOK SETUP' 'Magenta'
Say '  ------------------' 'Magenta'

# 1. Node.js
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
  Say '  Node.js is not installed. Opening the download page...' 'Yellow'
  Say '  Install the "LTS" version, then double-click Setup_My_Audiobook.bat again.' 'Yellow'
  Start-Process 'https://nodejs.org/en/download'
  Read-Host '  Press Enter to close'
  exit 1
}
$version = (node -v).TrimStart('v')
if ([int]($version.Split('.')[0]) -lt 20) {
  Say "  You have Node.js $version. Please install version 20 or newer from https://nodejs.org" 'Yellow'
  Read-Host '  Press Enter to close'
  exit 1
}
Say "  Node.js $version found." 'Green'

# 2. Packages
foreach ($part in 'server', 'client') {
  Say "  Installing packages for $part (this can take a few minutes the first time)..." 'Gray'
  Push-Location (Join-Path $project $part)
  npm install
  if ($LASTEXITCODE -ne 0) { Pop-Location; Say "  npm install failed in $part. Scroll up to see why." 'Red'; Read-Host '  Press Enter to close'; exit 1 }
  Pop-Location
}

# 3. Settings file for API keys
$envFile = Join-Path $project 'server\.env'
if (-not (Test-Path $envFile)) {
  Copy-Item (Join-Path $project 'server\.env.example') $envFile
  Say ''
  Say '  I made server\.env for your API keys and opened it in Notepad.' 'Yellow'
  Say '  Paste at least a GEMINI_API_KEY (free to create at https://aistudio.google.com/apikey),' 'Yellow'
  Say '  save the file, close Notepad, and come back here.' 'Yellow'
  Start-Process notepad.exe $envFile -Wait
} else {
  Say '  server\.env already exists, keeping your keys.' 'Green'
}

# 4. Start
Say ''
Say '  All set! Starting the app...' 'Green'
& (Join-Path $project 'start-my-audiobook.ps1')
