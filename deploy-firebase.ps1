# ============================================================
#  My Audiobook: put it online with Firebase
#  - The website goes to Firebase Hosting
#  - The server goes to Google Cloud Run (Firebase's server side)
#  - Books and audio are kept in a Cloud Storage bucket
#  Needs: a Firebase project on the Blaze (pay as you go) plan,
#  the Firebase CLI and the Google Cloud CLI. See README.md.
# ============================================================
$ErrorActionPreference = 'Continue'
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
$region = 'us-central1'
$service = 'my-audiobook-api'
function Say($text, $colour = 'White') { Write-Host $text -ForegroundColor $colour }
function Fail($text) { Say "  $text" 'Red'; Read-Host '  Press Enter to close'; exit 1 }

Say ''
Say '  PUT MY AUDIOBOOK ONLINE' 'Magenta'
Say '  -----------------------' 'Magenta'

# 1. Tools
if (-not (Get-Command firebase -ErrorAction SilentlyContinue)) {
  Say '  Installing the Firebase CLI (one time)...' 'Gray'
  npm install -g firebase-tools
  if (-not (Get-Command firebase -ErrorAction SilentlyContinue)) { Fail 'Could not install the Firebase CLI. Run: npm install -g firebase-tools' }
}
if (-not (Get-Command gcloud -ErrorAction SilentlyContinue)) {
  Say '  The Google Cloud CLI is not installed. Opening the download page...' 'Yellow'
  Start-Process 'https://cloud.google.com/sdk/docs/install'
  Fail 'Install it, close this window, and double-click Deploy_To_Firebase.bat again.'
}

# 2. Which Firebase project?
$rcFile = Join-Path $project '.firebaserc'
$projectId = ''
if (Test-Path $rcFile) {
  try { $projectId = (Get-Content $rcFile -Raw | ConvertFrom-Json).projects.default } catch { }
}
if (-not $projectId -or $projectId -eq 'your-firebase-project-id') {
  Say '  Find your project ID in the Firebase console: Project settings > General > Project ID' 'Cyan'
  $projectId = (Read-Host '  Type your Firebase project ID').Trim()
  if (-not $projectId) { Fail 'No project ID given. Nothing was changed.' }
  Set-Content -Path $rcFile -Value ("{`n  `"projects`": {`n    `"default`": `"$projectId`"`n  }`n}")
}
Say "  Project: $projectId" 'Green'

# 3. Read your keys from server\.env
$envFile = Join-Path $project 'server\.env'
if (-not (Test-Path $envFile)) { Fail 'server\.env is missing. Run Setup_My_Audiobook.bat first and add your keys.' }
$lines = Get-Content $envFile
$settings = [ordered]@{}
foreach ($line in $lines) {
  if ($line -match '^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$') { $settings[$Matches[1]] = $Matches[2].Trim().Trim('"') }
}
if (-not $settings['GEMINI_API_KEY'] -and -not $settings['ELEVENLABS_API_KEY']) { Fail 'Add a GEMINI_API_KEY or ELEVENLABS_API_KEY to server\.env first.' }

# An online app needs a password, or anyone with the link could spend your credits.
if (-not $settings['APP_PASSWORD']) {
  Say '  Online, the app needs a password so strangers cannot use your API keys.' 'Yellow'
  $pw = (Read-Host '  Choose a password for the app').Trim()
  if ($pw.Length -lt 6) { Fail 'Please use at least 6 characters.' }
  $settings['APP_PASSWORD'] = $pw
  $found = $false
  $lines = $lines | ForEach-Object { if ($_ -match '^\s*APP_PASSWORD\s*=') { $found = $true; "APP_PASSWORD=$pw" } else { $_ } }
  if (-not $found) { $lines += "APP_PASSWORD=$pw" }
  Set-Content -Path $envFile -Value $lines
  Say '  Saved it in server\.env.' 'Gray'
}

# 4. Sign in (opens your browser the first time)
$account = (gcloud auth list --filter=status:ACTIVE --format="value(account)") | Select-Object -First 1
if (-not $account) { gcloud auth login; if ($LASTEXITCODE -ne 0) { Fail 'Google sign-in failed.' } }
firebase login
gcloud config set project $projectId | Out-Null

Say '  Switching on the Google services the app needs (first time takes a minute)...' 'Gray'
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com storage.googleapis.com
if ($LASTEXITCODE -ne 0) { Fail 'Could not switch on the services. Is billing (Blaze plan) turned on for this project?' }

# 5. A storage bucket for books and audio
$bucket = $settings['STORAGE_BUCKET']
if (-not $bucket) { $bucket = "$projectId-audiobooks" }
gcloud storage buckets describe "gs://$bucket" --format="value(name)" *> $null
if ($LASTEXITCODE -ne 0) {
  Say "  Creating storage bucket gs://$bucket ..." 'Gray'
  gcloud storage buckets create "gs://$bucket" --location=$region --uniform-bucket-level-access
  if ($LASTEXITCODE -ne 0) { Fail "Could not create the bucket gs://$bucket." }
}
$projectNumber = gcloud projects describe $projectId --format="value(projectNumber)"
$serviceAccount = "$projectNumber-compute@developer.gserviceaccount.com"
gcloud storage buckets add-iam-policy-binding "gs://$bucket" --member="serviceAccount:$serviceAccount" --role="roles/storage.objectAdmin" *> $null

# 6. Deploy the server to Cloud Run
$settings['STORAGE_BUCKET'] = $bucket
$yamlFile = Join-Path $env:TEMP 'my-audiobook-env.yaml'
$yaml = @()
foreach ($key in $settings.Keys) {
  if ($key -eq 'PORT') { continue }   # Cloud Run sets the port itself
  $value = [string]$settings[$key]
  if ($value -eq '') { continue }
  $value = $value.Replace('\', '\\').Replace('"', '\"')
  $yaml += "${key}: `"$value`""
}
Set-Content -Path $yamlFile -Value $yaml -Encoding ASCII

Say '  Uploading the server to Cloud Run (5 to 10 minutes the first time)...' 'Cyan'
gcloud run deploy $service --source "$project\server" --region $region --allow-unauthenticated `
  --env-vars-file $yamlFile --memory 2Gi --cpu 2 --timeout 3600 --no-cpu-throttling `
  --max-instances 1 --concurrency 80 --quiet
$deployResult = $LASTEXITCODE
Remove-Item $yamlFile -Force -ErrorAction SilentlyContinue
if ($deployResult -ne 0) { Fail 'The server upload failed. Scroll up to see why.' }

# 7. Build the website and deploy it to Firebase Hosting
Say '  Building the website...' 'Cyan'
Push-Location (Join-Path $project 'client')
if (-not (Test-Path 'node_modules')) { npm install }
npm run build
$buildResult = $LASTEXITCODE
Pop-Location
if ($buildResult -ne 0) { Fail 'The website build failed. Scroll up to see why.' }

Push-Location $project
firebase deploy --only hosting --project $projectId
$hostResult = $LASTEXITCODE
Pop-Location
if ($hostResult -ne 0) { Fail 'Firebase Hosting deploy failed. Scroll up to see why.' }

Say ''
Say '  DONE! Your audiobook studio is online at:' 'Green'
Say "     https://$projectId.web.app" 'Green'
Say "  Password: the APP_PASSWORD in server\.env" 'Gray'
Say ''
Start-Process "https://$projectId.web.app"
Read-Host '  Press Enter to close this window'
