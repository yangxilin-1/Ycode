param(
  [string]$PythonExe = "",
  [switch]$SkipFrontendInstall
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

$Root = [string](Resolve-Path $PSScriptRoot)
$WebDir = Join-Path $Root "web"
$NpmCacheDir = Join-Path $Root ".npm-cache"
$ApiHost = "127.0.0.1"
$ApiPort = 7860
$FrontendPort = 5173

function Resolve-PythonExe {
  param([string]$Requested)

  $candidates = @()
  if ($Requested) { $candidates += $Requested }

  $anacondaPython = "D:\Users\73505\anaconda3\python.exe"
  if (Test-Path $anacondaPython) { $candidates += $anacondaPython }

  $userConda = Join-Path $env:USERPROFILE "anaconda3\python.exe"
  if (Test-Path $userConda) { $candidates += $userConda }

  $pythonCommand = Get-Command python -ErrorAction SilentlyContinue
  if ($pythonCommand) { $candidates += $pythonCommand.Source }

  foreach ($candidate in $candidates | Select-Object -Unique) {
    if ($candidate -and (Test-Path $candidate)) { return $candidate }
  }

  throw "Python executable not found. Pass -PythonExe explicitly."
}

function Test-ListeningPort {
  param([int]$Port)
  try {
    $null = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction Stop
    return $true
  } catch {
    return $false
  }
}

function Test-HttpHealthy {
  param([string]$Url)
  try {
    $response = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 5 -ErrorAction Stop
    return ($response.StatusCode -ge 200 -and $response.StatusCode -lt 300)
  } catch {
    return $false
  }
}

function Wait-HttpHealthy {
  param(
    [string]$Url,
    [int]$TimeoutSeconds = 300
  )

  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  while ((Get-Date) -lt $deadline) {
    if (Test-HttpHealthy -Url $Url) { return $true }
    Start-Sleep -Seconds 2
  }
  return $false
}

$PythonExe = Resolve-PythonExe -Requested $PythonExe
$backendHealthUrl = "http://$ApiHost`:$ApiPort/v1/ui/status"

if (-not (Test-ListeningPort -Port $ApiPort)) {
  New-Item -ItemType Directory -Force -Path (Join-Path $Root "backend\data") | Out-Null
  $backendArgs = @(
    "-m",
    "uvicorn",
    "backend.app.main:app",
    "--host",
    $ApiHost,
    "--port",
    [string]$ApiPort
  )

  $stdoutLog = Join-Path $Root "backend\data\backend-api.stdout.log"
  $stderrLog = Join-Path $Root "backend\data\backend-api.stderr.log"

  $process = Start-Process `
    -FilePath $PythonExe `
    -WorkingDirectory $Root `
    -ArgumentList $backendArgs `
    -RedirectStandardOutput $stdoutLog `
    -RedirectStandardError $stderrLog `
    -WindowStyle Hidden `
    -PassThru

  Write-Host "[y-web] Backend PID: $($process.Id)"
} else {
  Write-Host "[y-web] Backend port $ApiPort is already in use."
}

if (-not (Wait-HttpHealthy -Url $backendHealthUrl)) {
  throw "Backend did not become healthy. Check backend\data\backend-api.stderr.log"
}

if (-not $SkipFrontendInstall -and -not (Test-Path (Join-Path $WebDir "node_modules"))) {
  New-Item -ItemType Directory -Force -Path $NpmCacheDir | Out-Null
  Push-Location $WebDir
  try {
    npm install --cache $NpmCacheDir
  } finally {
    Pop-Location
  }
}

Write-Host "[y-web] Web UI: http://127.0.0.1:$FrontendPort"
Write-Host "[y-web] API:    http://$ApiHost`:$ApiPort"

Set-Location $WebDir
npm run dev -- --host 0.0.0.0 --port $FrontendPort
