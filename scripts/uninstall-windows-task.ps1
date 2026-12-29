#Requires -Version 5.1
<#
.SYNOPSIS
  Stops and removes the OllaLinkBridge Windows Scheduled Task and optionally removes
  the Private-network Windows Firewall rules. Preserves ~/.ollalink pairing credentials.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\scripts\uninstall-windows-task.ps1

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\scripts\uninstall-windows-task.ps1 -RemoveFirewall
#>

[CmdletBinding()]
param(
  [string]$DataDir = $env:OLLALINK_DATA_DIR,
  [switch]$RemoveFirewall
)

$ErrorActionPreference = 'Stop'

$TaskName = 'OllaLinkBridge'

$existingTask = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($existingTask) {
  try {
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  } catch {}
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
  Write-Host "Removed Windows Scheduled Task: $TaskName"
} else {
  Write-Host "Scheduled Task '$TaskName' was not installed."
}

if ([string]::IsNullOrWhiteSpace($DataDir)) {
  $DataDir = Join-Path $env:USERPROFILE '.ollalink'
}
$LauncherPath = Join-Path $DataDir 'run-bridge.ps1'
if (Test-Path -LiteralPath $LauncherPath) {
  Remove-Item -LiteralPath $LauncherPath -Force
}

if ($RemoveFirewall) {
  $principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
  $isAdmin = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)

  if (-not $isAdmin) {
    Write-Warning 'Removing firewall rules requires an elevated Administrator PowerShell session.'
  } else {
    Remove-NetFirewallRule -DisplayName 'OllaLink Bridge (TCP)' -ErrorAction SilentlyContinue
    Remove-NetFirewallRule -DisplayName 'OllaLink Bridge mDNS (UDP 5353)' -ErrorAction SilentlyContinue
    Write-Host 'Removed OllaLink Bridge Windows Firewall rules (if present).'
  }
}
