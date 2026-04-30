param(
  [switch]$Restart,
  [switch]$Background
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

$ProjectRoot = "D:\A-work\model-project\Ycode-desk"
$LocalRoot = "D:\A-work\model-project\Ycode-desk\ycode-local"
$ConfigPath = "D:\A-work\model-project\Ycode-desk\ycode-local\llama.cpp.env"

function Assert-PathExists {
  param(
    [string]$PathValue,
    [string]$Label
  )
  if (-not (Test-Path -LiteralPath $PathValue)) {
    throw "$Label not found: $PathValue"
  }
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
    [int]$TimeoutSeconds = 240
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
    $ids = @(
      Get-NetTCPConnection -LocalPort $PortValue -State Listen -ErrorAction Stop |
        Select-Object -ExpandProperty OwningProcess -Unique
    )
    if ($ids.Count -gt 0) { return $ids }
  } catch {
    # Fall back to netstat below.
  }

  $netstatIds = @(
    netstat -ano |
      Select-String ":$PortValue\s+.*LISTENING\s+(\d+)" |
      ForEach-Object { [int]$_.Matches[0].Groups[1].Value } |
      Select-Object -Unique
  )
  return $netstatIds
}

function Stop-PortProcess {
  param([int]$PortValue)
  foreach ($processId in Get-PortProcessIds -PortValue $PortValue) {
    if ($processId -and $processId -ne 0) {
      Stop-Process -Id $processId -Force -ErrorAction Stop
      Write-Host "[model] Stopped process on port $PortValue, PID=$processId"
    }
  }
}

function Start-LlamaProcess {
  param(
    [string[]]$LlamaArguments,
    [bool]$BackgroundMode
  )

  $startArgs = @{
    FilePath = $LlamaBinary
    WorkingDirectory = (Split-Path -Parent $LlamaBinary)
    ArgumentList = $LlamaArguments
    RedirectStandardOutput = $StdoutLog
    RedirectStandardError = $StderrLog
    PassThru = $true
  }

  if ($BackgroundMode) {
    return Start-Process @startArgs -WindowStyle Hidden
  }

  return Start-Process @startArgs -NoNewWindow
}

function Stop-OwnedProcess {
  param([int]$ProcessId)

  if (-not $ProcessId) { return }
  try {
    $owned = Get-Process -Id $ProcessId -ErrorAction Stop
    if (-not $owned.HasExited) {
      Stop-Process -Id $ProcessId -Force -ErrorAction Stop
      Write-Host "[model] Stopped owned llama.cpp process, PID=$ProcessId"
    }
  } catch {
    # Process already exited.
  }
}

function Read-EnvFile {
  param([string]$PathValue)

  $values = @{}
  if (-not (Test-Path -LiteralPath $PathValue)) { return $values }

  foreach ($line in Get-Content -LiteralPath $PathValue) {
    $trimmed = $line.Trim()
    if (-not $trimmed -or $trimmed.StartsWith("#")) { continue }

    $separator = $trimmed.IndexOf("=")
    if ($separator -lt 0) { continue }

    $key = $trimmed.Substring(0, $separator).Trim()
    $value = $trimmed.Substring($separator + 1).Trim()
    if (
      ($value.StartsWith('"') -and $value.EndsWith('"')) -or
      ($value.StartsWith("'") -and $value.EndsWith("'"))
    ) {
      $value = $value.Substring(1, $value.Length - 2)
    }
    $values[$key] = $value
  }

  return $values
}

function Get-ConfigValue {
  param(
    [hashtable]$Config,
    [string]$Name,
    [string]$Default = ""
  )

  if ($Config.ContainsKey($Name) -and $null -ne $Config[$Name] -and [string]$Config[$Name] -ne "") {
    return [string]$Config[$Name]
  }
  return $Default
}

function Resolve-ConfiguredPath {
  param(
    [string]$Value,
    [string]$ConfigDir,
    [string]$BaseDir
  )

  if ([System.IO.Path]::IsPathRooted($Value)) {
    return [System.IO.Path]::GetFullPath($Value)
  }

  $candidates = @(
    [System.IO.Path]::GetFullPath((Join-Path $ConfigDir $Value)),
    [System.IO.Path]::GetFullPath((Join-Path $BaseDir $Value)),
    [System.IO.Path]::GetFullPath((Join-Path ([string](Get-Location)) $Value))
  )

  foreach ($candidate in $candidates) {
    if (Test-Path -LiteralPath $candidate) { return $candidate }
  }
  return $candidates[0]
}

function Find-LlamaServerBinary {
  param([string]$SourceDir)

  $candidates = @(
    (Join-Path $SourceDir "build\bin\Release\llama-server.exe"),
    (Join-Path $SourceDir "build\bin\llama-server.exe"),
    (Join-Path $SourceDir "build\bin\Debug\llama-server.exe"),
    (Join-Path $SourceDir "llama-server.exe")
  )

  foreach ($candidate in $candidates) {
    if (Test-Path -LiteralPath $candidate) { return [System.IO.Path]::GetFullPath($candidate) }
  }
  return [System.IO.Path]::GetFullPath($candidates[0])
}

function Parse-Integer {
  param(
    [string]$Value,
    [int]$Default
  )

  $parsed = 0
  if ([int]::TryParse($Value, [ref]$parsed)) { return $parsed }
  return $Default
}

function Parse-ExtraArgs {
  param([string]$Value)

  if (-not $Value) { return @() }
  try {
    $parsed = $Value | ConvertFrom-Json -ErrorAction Stop
    if ($parsed -is [array]) {
      return @($parsed | Where-Object { $_ -is [string] })
    }
  } catch {
    return @($Value -split "\s+" | Where-Object { $_ })
  }
  return @()
}

function Add-ArgValue {
  param(
    [System.Collections.Generic.List[string]]$ArgList,
    [string]$Name,
    [string]$Value
  )

  if ($Value -ne "") {
    [void]$ArgList.Add($Name)
    [void]$ArgList.Add($Value)
  }
}

Assert-PathExists -PathValue $ProjectRoot -Label "Project root"
Assert-PathExists -PathValue $LocalRoot -Label "Local root"

$Config = Read-EnvFile -PathValue $ConfigPath
$ConfigDir = Split-Path -Parent $ConfigPath
$SourceDir = Resolve-ConfiguredPath -Value (Get-ConfigValue $Config "LLAMA_CPP_SOURCE_DIR" "llama.cpp") -ConfigDir $ConfigDir -BaseDir $ProjectRoot
$ConfiguredBinary = Get-ConfigValue $Config "LLAMA_CPP_BINARY_PATH"
$LlamaBinary = if ($ConfiguredBinary) {
  Resolve-ConfiguredPath -Value $ConfiguredBinary -ConfigDir $ConfigDir -BaseDir $ProjectRoot
} else {
  Find-LlamaServerBinary -SourceDir $SourceDir
}
$ModelPath = Resolve-ConfiguredPath -Value (Get-ConfigValue $Config "LLAMA_CPP_MODEL_PATH" "models/gemma-4-26B-A4B/gemma-4-26B-A4B-it-UD-IQ3_S.gguf") -ConfigDir $ConfigDir -BaseDir $ProjectRoot
$ConfiguredMmproj = Get-ConfigValue $Config "LLAMA_CPP_MMPROJ_PATH"
$MmprojPath = if ($ConfiguredMmproj) {
  Resolve-ConfiguredPath -Value $ConfiguredMmproj -ConfigDir $ConfigDir -BaseDir $ProjectRoot
} else {
  ""
}
$ConfiguredLogPath = Resolve-ConfiguredPath -Value (Get-ConfigValue $Config "LLAMA_CPP_LOG_PATH" "logs/llama-server.log") -ConfigDir $ConfigDir -BaseDir $ProjectRoot
$LogDir = Split-Path -Parent $ConfiguredLogPath
$LogBaseName = [System.IO.Path]::GetFileNameWithoutExtension($ConfiguredLogPath)
$StdoutLog = Join-Path $LogDir "$LogBaseName.stdout.log"
$StderrLog = Join-Path $LogDir "$LogBaseName.stderr.log"

$HostAddress = Get-ConfigValue $Config "LLAMA_CPP_HOST" "127.0.0.1"
$Port = Parse-Integer -Value (Get-ConfigValue $Config "LLAMA_CPP_PORT" "8012") -Default 8012
$ModelAlias = Get-ConfigValue $Config "LLAMA_CPP_MODEL_ALIAS" ([System.IO.Path]::GetFileNameWithoutExtension($ModelPath))
$StartupTimeoutSeconds = Parse-Integer -Value (Get-ConfigValue $Config "LLAMA_CPP_STARTUP_TIMEOUT_SECONDS" "240") -Default 240
$HealthUrl = "http://$HostAddress`:$Port/health"
$ModelsUrl = "http://$HostAddress`:$Port/v1/models"

Assert-PathExists -PathValue $LlamaBinary -Label "llama-server"
Assert-PathExists -PathValue $ModelPath -Label "model"
if ($MmprojPath) {
  Assert-PathExists -PathValue $MmprojPath -Label "mmproj"
}

if ($Restart) {
  Stop-PortProcess -PortValue $Port
  Start-Sleep -Seconds 1
}

if (Test-HttpOk -Url $ModelsUrl) {
  if ($Background) {
    Write-Host "[model] Already running: $ModelsUrl"
    exit 0
  }

  Write-Host "[model] Existing model service found. Restarting it so this window owns the process..."
  Stop-PortProcess -PortValue $Port
  Start-Sleep -Seconds 1
} else {
  $portProcessIds = @(Get-PortProcessIds -PortValue $Port)
  if ($portProcessIds.Count -gt 0) {
    if ($Background) {
      Write-Host "[model] Port $Port is already in use but llama.cpp is not ready yet. PIDs: $($portProcessIds -join ', ')"
      Write-Host "[model] Waiting for the existing model service to become healthy..."
      if (Wait-HttpOk -Url $HealthUrl -TimeoutSeconds $StartupTimeoutSeconds) {
        Write-Host "[model] Ready: $ModelsUrl"
        exit 0
      }

      Write-Host "[model] Existing process did not become healthy. Restarting it..."
      Stop-PortProcess -PortValue $Port
      Start-Sleep -Seconds 1
    } else {
      Write-Host "[model] Port $Port is occupied by an unhealthy process. Restarting it so this window owns the process..."
      Stop-PortProcess -PortValue $Port
      Start-Sleep -Seconds 1
    }
  }
}

New-Item -ItemType Directory -Force -Path $LogDir | Out-Null

$LlamaArgsList = [System.Collections.Generic.List[string]]::new()
Add-ArgValue -ArgList $LlamaArgsList -Name "-m" -Value $ModelPath
Add-ArgValue -ArgList $LlamaArgsList -Name "--host" -Value $HostAddress
Add-ArgValue -ArgList $LlamaArgsList -Name "--port" -Value ([string]$Port)
Add-ArgValue -ArgList $LlamaArgsList -Name "--alias" -Value $ModelAlias
if ($MmprojPath) {
  Add-ArgValue -ArgList $LlamaArgsList -Name "--mmproj" -Value $MmprojPath
}
Add-ArgValue -ArgList $LlamaArgsList -Name "-c" -Value (Get-ConfigValue $Config "LLAMA_CPP_CTX_SIZE" "262144")
Add-ArgValue -ArgList $LlamaArgsList -Name "-n" -Value (Get-ConfigValue $Config "LLAMA_CPP_N_PREDICT" "131072")
Add-ArgValue -ArgList $LlamaArgsList -Name "-ngl" -Value (Get-ConfigValue $Config "LLAMA_CPP_N_GPU_LAYERS" "99")
Add-ArgValue -ArgList $LlamaArgsList -Name "--parallel" -Value (Get-ConfigValue $Config "LLAMA_CPP_PARALLEL" "1")
Add-ArgValue -ArgList $LlamaArgsList -Name "--n-cpu-moe" -Value (Get-ConfigValue $Config "LLAMA_CPP_N_CPU_MOE_LAYERS" "0")
Add-ArgValue -ArgList $LlamaArgsList -Name "--threads-http" -Value (Get-ConfigValue $Config "LLAMA_CPP_THREADS_HTTP" "8")
Add-ArgValue -ArgList $LlamaArgsList -Name "--flash-attn" -Value (Get-ConfigValue $Config "LLAMA_CPP_FLASH_ATTN" "auto")
Add-ArgValue -ArgList $LlamaArgsList -Name "--reasoning" -Value (Get-ConfigValue $Config "LLAMA_CPP_REASONING" "off")
Add-ArgValue -ArgList $LlamaArgsList -Name "--reasoning-format" -Value (Get-ConfigValue $Config "LLAMA_CPP_REASONING_FORMAT" "none")
Add-ArgValue -ArgList $LlamaArgsList -Name "--reasoning-budget" -Value (Get-ConfigValue $Config "LLAMA_CPP_REASONING_BUDGET" "-1")
foreach ($extraArg in Parse-ExtraArgs -Value (Get-ConfigValue $Config "LLAMA_CPP_EXTRA_ARGS" '["--metrics","--slots","--no-webui","-ctk","q4_0","-ctv","q4_0","--jinja"]')) {
  [void]$LlamaArgsList.Add($extraArg)
}
$LlamaArgs = $LlamaArgsList.ToArray()

if ($Background) {
  $process = Start-LlamaProcess -LlamaArguments $LlamaArgs -BackgroundMode $true

  Write-Host "[model] Starting llama.cpp in background, PID=$($process.Id)"
  Write-Host "[model] Config: $ConfigPath"
  Write-Host "[model] Model: $ModelPath"
  Write-Host "[model] API:   $ModelsUrl"
  Write-Host "[model] Logs:  $StdoutLog"
  Write-Host "[model]        $StderrLog"

  if (-not (Wait-HttpOk -Url $HealthUrl -TimeoutSeconds $StartupTimeoutSeconds)) {
    throw "llama.cpp did not become healthy in time. Check logs under $LogDir"
  }

  Write-Host "[model] Ready: $ModelsUrl"
  exit 0
}

$process = Start-LlamaProcess -LlamaArguments $LlamaArgs -BackgroundMode $false
$script:OwnedModelProcessId = $process.Id
$exitSubscription = Register-EngineEvent PowerShell.Exiting -Action {
  if ($script:OwnedModelProcessId) {
    Stop-Process -Id $script:OwnedModelProcessId -Force -ErrorAction SilentlyContinue
  }
}

try {
  Write-Host "[model] Starting llama.cpp, PID=$($process.Id)"
  Write-Host "[model] Config: $ConfigPath"
  Write-Host "[model] Model: $ModelPath"
  Write-Host "[model] API:   $ModelsUrl"
  Write-Host "[model] Logs:  $StdoutLog"
  Write-Host "[model]        $StderrLog"

  if (-not (Wait-HttpOk -Url $HealthUrl -TimeoutSeconds $StartupTimeoutSeconds)) {
    throw "llama.cpp did not become healthy in time. Check logs under $LogDir"
  }

  Write-Host "[model] Ready: $ModelsUrl"
  Write-Host "[model] Keep this window open. Close it or press Ctrl+C to stop the model service."

  while ($true) {
    $process.Refresh()
    if ($process.HasExited) {
      Write-Host "[model] llama.cpp exited with code $($process.ExitCode)"
      exit $process.ExitCode
    }
    Start-Sleep -Seconds 2
  }
} finally {
  if ($exitSubscription) {
    Unregister-Event -SubscriptionId $exitSubscription.Id -ErrorAction SilentlyContinue
    Remove-Job -Id $exitSubscription.Id -Force -ErrorAction SilentlyContinue
  }
  Stop-OwnedProcess -ProcessId $process.Id
}
