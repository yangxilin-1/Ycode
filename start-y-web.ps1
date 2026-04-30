param(
  [string]$PythonExe = "",
  [switch]$RestartBackend,
  [switch]$SkipFrontendInstall
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

$ProjectRoot = "D:\A-work\model-project\Ycode-desk"
$YWebRoot = "D:\A-work\model-project\Ycode-desk\y-web"
$WebDir = "D:\A-work\model-project\Ycode-desk\y-web\web"
$ModelScript = "D:\A-work\model-project\Ycode-desk\start-model-service.ps1"
$NpmCacheDir = "D:\A-work\model-project\Ycode-desk\y-web\.npm-cache"

$ApiHost = "127.0.0.1"
$ApiPort = 7860
$FrontendHost = "0.0.0.0"
$FrontendPort = 5173
$BackendHealthUrl = "http://$ApiHost`:$ApiPort/v1/ui/status"
$WebUrl = "http://127.0.0.1:$FrontendPort"

function Assert-PathExists {
  param(
    [string]$PathValue,
    [string]$Label
  )
  if (-not (Test-Path -LiteralPath $PathValue)) {
    throw "$Label not found: $PathValue"
  }
}

function Resolve-PythonExe {
  param([string]$Requested)

  $candidates = @()
  if ($Requested) { $candidates += $Requested }

  $anacondaPython = "D:\Users\73505\anaconda3\python.exe"
  if (Test-Path -LiteralPath $anacondaPython) { $candidates += $anacondaPython }

  $userConda = Join-Path $env:USERPROFILE "anaconda3\python.exe"
  if (Test-Path -LiteralPath $userConda) { $candidates += $userConda }

  $pythonCommand = Get-Command python -ErrorAction SilentlyContinue
  if ($pythonCommand) { $candidates += $pythonCommand.Source }

  foreach ($candidate in $candidates | Select-Object -Unique) {
    if ($candidate -and (Test-Path -LiteralPath $candidate)) { return $candidate }
  }

  throw "Python executable not found. Pass -PythonExe explicitly."
}

function Test-HttpOk {
  param([string]$Url)
  try {
    $response = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 5 -ErrorAction Stop
    return ($response.StatusCode -ge 200 -and $response.StatusCode -lt 300)
  } catch {
    return $false
  }
}

function Wait-HttpOk {
  param(
    [string]$Url,
    [int]$TimeoutSeconds = 300
  )

  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  while ((Get-Date) -lt $deadline) {
    if (Test-HttpOk -Url $Url) { return $true }
    Start-Sleep -Seconds 2
  }
  return $false
}

function Get-PortProcessIds {
  param([int]$PortValue)
  try {
    return @(
      Get-NetTCPConnection -LocalPort $PortValue -State Listen -ErrorAction Stop |
        Select-Object -ExpandProperty OwningProcess -Unique
    )
  } catch {
    return @()
  }
}

function Stop-PortProcess {
  param([int]$PortValue)
  foreach ($processId in Get-PortProcessIds -PortValue $PortValue) {
    if ($processId -and $processId -ne 0) {
      Stop-Process -Id $processId -Force -ErrorAction Stop
      Write-Host "[y-web] Stopped process on port $PortValue, PID=$processId"
    }
  }
}

Assert-PathExists -PathValue $ProjectRoot -Label "Project root"
Assert-PathExists -PathValue $YWebRoot -Label "y-web root"
Assert-PathExists -PathValue $WebDir -Label "web directory"
Assert-PathExists -PathValue $ModelScript -Label "model startup script"

Write-Host "[y-web] Ensuring model service..."
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $ModelScript -Background
if ($LASTEXITCODE -ne 0) {
  throw "Model service startup failed."
}

$PythonExe = Resolve-PythonExe -Requested $PythonExe

if ($RestartBackend) {
  Stop-PortProcess -PortValue $ApiPort
  Start-Sleep -Seconds 1
}

if (-not (Test-HttpOk -Url $BackendHealthUrl)) {
  $backendDataDir = "D:\A-work\model-project\Ycode-desk\y-web\backend\data"
  $stdoutLog = "D:\A-work\model-project\Ycode-desk\y-web\backend\data\backend-api.stdout.log"
  $stderrLog = "D:\A-work\model-project\Ycode-desk\y-web\backend\data\backend-api.stderr.log"
  New-Item -ItemType Directory -Force -Path $backendDataDir | Out-Null

  $backendArgs = @(
    "-m",
    "uvicorn",
    "backend.app.main:app",
    "--host",
    $ApiHost,
    "--port",
    [string]$ApiPort
  )

  $process = Start-Process `
    -FilePath $PythonExe `
    -WorkingDirectory $YWebRoot `
    -ArgumentList $backendArgs `
    -RedirectStandardOutput $stdoutLog `
    -RedirectStandardError $stderrLog `
    -WindowStyle Hidden `
    -PassThru

  Write-Host "[y-web] Backend starting, PID=$($process.Id)"
  Write-Host "[y-web] Backend logs: $stdoutLog"
  Write-Host "[y-web]               $stderrLog"
} else {
  Write-Host "[y-web] Backend already healthy: $BackendHealthUrl"
}

if (-not (Wait-HttpOk -Url $BackendHealthUrl -TimeoutSeconds 300)) {
  throw "Backend did not become healthy. Check y-web\backend\data\backend-api.stderr.log"
}

if (-not $SkipFrontendInstall -and -not (Test-Path -LiteralPath (Join-Path $WebDir "node_modules\.bin\vite.cmd"))) {
  New-Item -ItemType Directory -Force -Path $NpmCacheDir | Out-Null
  Push-Location $WebDir
  try {
    npm install --cache $NpmCacheDir
  } finally {
    Pop-Location
  }
}

Write-Host ""
Write-Host "========================================"
Write-Host "  y-web started"
Write-Host "========================================"
Write-Host "[y-web] Web UI: $WebUrl"
Write-Host "[y-web] API:    http://$ApiHost`:$ApiPort"
Write-Host "[y-web] Model:  http://127.0.0.1:8012/v1/models"
Write-Host ""

Push-Location $WebDir
try {
  npm run dev -- --host $FrontendHost --port $FrontendPort
} finally {
  Pop-Location
}
