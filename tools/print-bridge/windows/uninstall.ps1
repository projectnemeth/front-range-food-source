# Stops and removes the FRFS print bridge from this PC. Start it with Uninstall.cmd.
# Keeps the settings (printer address and secret) unless you choose to delete them.
$ErrorActionPreference = 'Stop'
$TaskName = 'FRFS Print Bridge'
$Dir = Join-Path $env:ProgramData 'frfs-print-bridge'
$Node = Join-Path $Dir 'node.exe'

function Finish($code) {
  Write-Host ''
  Read-Host 'Press Enter to close this window' | Out-Null
  exit $code
}

$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
  [Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) {
  try {
    Start-Process powershell.exe -Verb RunAs -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"") | Out-Null
  } catch {
    Write-Host 'Removing the print bridge needs administrator permission. Run Uninstall.cmd again and choose Yes.' -ForegroundColor Red
    Finish 1
  }
  exit 0
}

try {
  if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
  }
  # Only the bridge's own node.exe, not any other Node program on this PC.
  Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.ExecutablePath -eq $Node } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Seconds 1
  $answer = Read-Host 'Also delete its settings and log? (y/N)'
  if ($answer -match '^[Yy]') {
    Remove-Item -Recurse -Force $Dir -ErrorAction SilentlyContinue
  } else {
    foreach ($f in @('node.exe', 'bridge.mjs', 'keep-awake.ps1')) {
      Remove-Item -Force (Join-Path $Dir $f) -ErrorAction SilentlyContinue
    }
  }
  Write-Host 'Print bridge removed.' -ForegroundColor Green
  Finish 0
} catch {
  Write-Host "Removal stopped: $($_.Exception.Message)" -ForegroundColor Red
  Finish 1
}
