#Requires -Version 5.1
<#
.SYNOPSIS
  Installs OllaLink Bridge as a Windows Scheduled Task so it starts automatically at logon
  and stays running in the background. Optionally opens Private-network firewall rules
  for LAN WebSocket/Blob Proxy (TCP 11435) and mDNS discovery (UDP 5353).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\scripts\install-windows-task.ps1

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\scripts\install-windows-task.ps1 `
    -RelayUrl "wss://ollalink-relay.your-name.workers.dev" -ConfigureFirewall
#>

[CmdletBinding()]
param(
  [string]$RelayUrl = $env:OLLALINK_RELAY_URL,
  [int]$Port = 11435,
  [string]$DisplayName = $env:OLLALINK_NAME,
  [string]$OllamaUrl = $env:OLLALINK_OLLAMA_URL,
  [string]$OllamaModelsDir = $env:OLLAMA_MODELS,
  [string]$DataDir = $env:OLLALINK_DATA_DIR,
  [switch]$NoMdns,
  [switch]$ConfigureFirewall
)

$ErrorActionPreference = 'Stop'

$TaskName = 'OllaLinkBridge'
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot = (Resolve-Path (Join-Path $ScriptDir '..')).Path
$CliEntry = Join-Path $RepoRoot 'packages\bridge\dist\cli.js'

if (-not (Test-Path -LiteralPath $CliEntry)) {
  Write-Error "Bridge build artifact not found at '$CliEntry'. Run 'pnpm build' first."
  exit 1
}

$NodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $NodeCmd) {
  Write-Error "Node.js ('node') was not found in PATH. Install Node.js 22+ and try again."
  exit 1
}
$NodeBin = $NodeCmd.Source

if ([string]::IsNullOrWhiteSpace($DataDir)) {
  $DataDir = Join-Path $env:USERPROFILE '.ollalink'
}
New-Item -ItemType Directory -Path $DataDir -Force | Out-Null

$StdoutLog = Join-Path $DataDir 'bridge.log'
$StderrLog = Join-Path $DataDir 'bridge.error.log'
$LauncherPath = Join-Path $DataDir 'run-bridge.ps1'

function Escape-SingleQuotedPs([string]$Value) {
  return $Value.Replace("'", "''")
}

$envLines = New-Object System.Collections.Generic.List[string]
$envLines.Add("`$env:OLLALINK_PORT = '$Port'")
$envLines.Add("`$env:OLLALINK_DATA_DIR = '$(Escape-SingleQuotedPs $DataDir)'")
if (-not [string]::IsNullOrWhiteSpace($RelayUrl)) {
  $envLines.Add("`$env:OLLALINK_RELAY_URL = '$(Escape-SingleQuotedPs $RelayUrl.Trim())'")
}
if (-not [string]::IsNullOrWhiteSpace($DisplayName)) {
  $envLines.Add("`$env:OLLALINK_NAME = '$(Escape-SingleQuotedPs $DisplayName.Trim())'")
}
if (-not [string]::IsNullOrWhiteSpace($OllamaUrl)) {
  $envLines.Add("`$env:OLLALINK_OLLAMA_URL = '$(Escape-SingleQuotedPs $OllamaUrl.Trim())'")
}
if (-not [string]::IsNullOrWhiteSpace($OllamaModelsDir)) {
  $envLines.Add("`$env:OLLAMA_MODELS = '$(Escape-SingleQuotedPs $OllamaModelsDir.Trim())'")
}

$extraCliArgs = if ($NoMdns) { ", '--no-mdns'" } else { '' }
$launcherContent = @"
`$ErrorActionPreference = 'Continue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
`$OutputEncoding = [System.Text.Encoding]::UTF8
$($envLines -join "`r`n")
Set-Location -LiteralPath '$(Escape-SingleQuotedPs $RepoRoot)'
`$cliArgs = @('$(Escape-SingleQuotedPs $CliEntry)'$extraCliArgs)
& '$(Escape-SingleQuotedPs $NodeBin)' @cliArgs 1>> '$(Escape-SingleQuotedPs $StdoutLog)' 2>> '$(Escape-SingleQuotedPs $StderrLog)'
"@

Set-Content -LiteralPath $LauncherPath -Value $launcherContent -Encoding UTF8

# Stop existing task before replacing it
$existingTask = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($existingTask) {
  try {
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  } catch {}
}

$psExe = (Get-Command powershell.exe).Source
$taskArgs = "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$LauncherPath`""
$action = New-ScheduledTaskAction -Execute $psExe -Argument $taskArgs -WorkingDirectory $RepoRoot
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -StartWhenAvailable `
  -RestartCount 999 `
  -RestartInterval (New-TimeSpan -Minutes 1) `
  -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -MultipleInstances IgnoreNew

Register-ScheduledTask `
  -TaskName $TaskName `
  -Action $action `
  -Trigger $trigger `
  -Settings $settings `
  -Description 'OllaLink Bridge background daemon for LAN and zero-knowledge Relay access to local Ollama.' `
  -Force | Out-Null

Start-ScheduledTask -TaskName $TaskName

Write-Host "Installed and started Windows Scheduled Task: $TaskName"
Write-Host "  Launcher : $LauncherPath"
Write-Host "  Logs     : $StdoutLog"
Write-Host "  Port     : $Port"
if (-not [string]::IsNullOrWhiteSpace($RelayUrl)) {
  Write-Host "  Relay    : $RelayUrl"
}

if ($ConfigureFirewall) {
  $principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
  $isAdmin = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)

  if (-not $isAdmin) {
    Write-Warning 'Firewall rules require an elevated Administrator PowerShell session.'
    Write-Host "Run the following in an Administrator PowerShell to allow LAN discovery and connections:"
    Write-Host "  New-NetFirewallRule -DisplayName 'OllaLink Bridge (TCP)' -Direction Inbound -Action Allow -Protocol TCP -LocalPort $Port -Profile Private"
    Write-Host "  New-NetFirewallRule -DisplayName 'OllaLink Bridge mDNS (UDP 5353)' -Direction Inbound -Action Allow -Protocol UDP -LocalPort 5353 -Profile Private"
  } else {
    $tcpRuleName = 'OllaLink Bridge (TCP)'
    $udpRuleName = 'OllaLink Bridge mDNS (UDP 5353)'

    Remove-NetFirewallRule -DisplayName $tcpRuleName -ErrorAction SilentlyContinue
    Remove-NetFirewallRule -DisplayName $udpRuleName -ErrorAction SilentlyContinue

    New-NetFirewallRule `
      -DisplayName $tcpRuleName `
      -Direction Inbound `
      -Action Allow `
      -Protocol TCP `
      -LocalPort $Port `
      -Profile Private | Out-Null

    New-NetFirewallRule `
      -DisplayName $udpRuleName `
      -Direction Inbound `
      -Action Allow `
      -Protocol UDP `
      -LocalPort 5353 `
      -Profile Private | Out-Null

    Write-Host "Configured Windows Firewall (Private profile): TCP $Port & UDP 5353 allowed."
  }
} else {
  Write-Host "Tip: Re-run with -ConfigureFirewall (as Administrator) to allow Private LAN TCP $Port & UDP 5353."
}
