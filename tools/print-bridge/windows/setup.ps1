# Installs or updates the FRFS print bridge on this Windows PC. Start it with Setup.cmd.
#
#   Setup.cmd                 install, or update the program and keep settings
#   Setup.cmd -Reconfigure    ask for the settings again
#
# The package brings its own copy of Node.js (the official, signed node.exe), so nothing
# else is installed. The bridge runs as a scheduled task under the SYSTEM account: it
# starts when Windows starts (no one needs to sign in), shows no window, is restarted if
# it stops, and keeps the PC from sleeping while a pickup is open. Its folder is readable
# only by administrators, because it holds the secret.
param([switch]$Reconfigure)

$ErrorActionPreference = 'Stop'
$TaskName = 'FRFS Print Bridge'
$Dir = Join-Path $env:ProgramData 'frfs-print-bridge'
$Node = Join-Path $Dir 'node.exe'
$Bridge = Join-Path $Dir 'bridge.mjs'
$Config = Join-Path $Dir 'config.json'
$LogDir = Join-Path $Dir 'logs'
$Log = Join-Path $LogDir 'bridge.log'
$Files = @('node.exe', 'bridge.mjs', 'keep-awake.ps1')

function Finish($code) {
  Write-Host ''
  Read-Host 'Press Enter to close this window' | Out-Null
  exit $code
}

# The bridge's own node.exe processes, and no other Node programs on this PC.
function Stop-Bridge {
  Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.ExecutablePath -eq $Node } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}

function Test-BridgeRunning {
  [bool](Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.ExecutablePath -eq $Node })
}

# Administrator rights are needed to create the task and protect the settings folder.
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
  [Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) {
  $argList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"")
  if ($Reconfigure) { $argList += '-Reconfigure' }
  try {
    Start-Process powershell.exe -Verb RunAs -ArgumentList $argList | Out-Null
  } catch {
    Write-Host 'Setup needs administrator permission. Run Setup.cmd again and choose Yes.' -ForegroundColor Red
    Finish 1
  }
  exit 0
}

$paused = $false
$completed = $false

# If setup stops after pausing an earlier install, let that install carry on as before.
function Resume-OldBridge {
  if ($script:paused -and -not $script:completed) {
    $script:paused = $false
    if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
      Enable-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue | Out-Null
      Start-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    }
  }
}

try {
  foreach ($f in $Files) {
    if (-not (Test-Path (Join-Path $PSScriptRoot $f))) {
      throw "$f was not found next to this script ($PSScriptRoot). Unzip the whole folder first."
    }
  }

  Write-Host 'FRFS print bridge setup' -ForegroundColor Cyan
  Write-Host ''

  # Questions first, while any earlier install keeps running.
  $newSettings = $null
  $newSecret = $false
  if (-not (Test-Path $Config) -or $Reconfigure) {
    $appUrl = $null
    while (-not $appUrl) {
      $answer = Read-Host 'Pickup app address [https://app.frontrangefoodsource.org]'
      if (-not $answer) { $answer = 'https://app.frontrangefoodsource.org' }
      $answer = $answer.Trim().TrimEnd('/')
      $uri = $null
      if ([Uri]::TryCreate($answer, [UriKind]::Absolute, [ref]$uri) -and $uri.Scheme -eq 'https') {
        $appUrl = $answer
      } else {
        Write-Host 'The address must start with https:// (for example https://app.frontrangefoodsource.org).' -ForegroundColor Yellow
      }
    }

    $defaultHost = $null
    try {
      $port = Get-Printer -ErrorAction Stop | Where-Object { $_.Name -match 'zebra|zd4' } |
        ForEach-Object { Get-PrinterPort -Name $_.PortName -ErrorAction SilentlyContinue } |
        Where-Object { $_.PrinterHostAddress } | Select-Object -First 1
      if ($port) { $defaultHost = $port.PrinterHostAddress }
    } catch {}
    $shown = if ($defaultHost) { $defaultHost } else { 'none found' }
    $printerHost = Read-Host "Label printer IP address [$shown]"
    if (-not $printerHost) { $printerHost = $defaultHost }
    if (-not $printerHost) { throw 'A printer address is needed.' }
    $printerHost = $printerHost.Trim()

    Write-Host ''
    Write-Host 'Paste the bridge secret: the same one PICKUP_BRIDGE_SECRET has in Vercel.'
    Write-Host 'Leave it blank to create a new one (then Vercel must be updated).'
    $secure = Read-Host 'Bridge secret' -AsSecureString
    $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try { $secret = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr).Trim() }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
    if (-not $secret) {
      $bytes = New-Object byte[] 32
      [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
      $secret = -join ($bytes | ForEach-Object { $_.ToString('x2') })
      $newSecret = $true
    }
    if ($secret.Length -lt 32) { throw 'The secret must be at least 32 characters.' }
    $newSettings = [ordered]@{ appUrl = $appUrl; secret = $secret; printerHost = $printerHost; printerPort = 9100 } |
      ConvertTo-Json
  }

  # Now pause any earlier install. Disabling the task stops its 5-minute check from
  # starting the old copy again while files are replaced.
  if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
    $paused = $true
    Disable-ScheduledTask -TaskName $TaskName | Out-Null
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  }
  Stop-Bridge
  Start-Sleep -Seconds 1

  New-Item -ItemType Directory -Force -Path $Dir, $LogDir | Out-Null
  # Only SYSTEM and Administrators may use the folder: it holds the secret, and the
  # program runs as SYSTEM. Administrators take ownership first, in case someone else
  # created the folder, and everything inside goes back to inheriting from it.
  # Everyone may read the log, which has no names or secrets. SIDs are used so this
  # works on Windows in any language.
  & icacls.exe $Dir /setowner '*S-1-5-32-544' /T /C /Q | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "Could not take ownership of $Dir (icacls exit $LASTEXITCODE)." }
  & icacls.exe "$Dir\*" /reset /T /C /Q | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "Could not reset permissions inside $Dir (icacls exit $LASTEXITCODE)." }
  & icacls.exe $Dir /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' /Q | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "Could not protect the folder $Dir (icacls exit $LASTEXITCODE)." }
  & icacls.exe $LogDir /grant '*S-1-5-32-545:(OI)(CI)RX' /Q | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "Could not set permissions on $LogDir (icacls exit $LASTEXITCODE)." }

  foreach ($f in $Files) {
    $target = Join-Path $Dir $f
    Copy-Item -Force (Join-Path $PSScriptRoot $f) $target
    Unblock-File $target -ErrorAction SilentlyContinue
  }

  if ($newSettings) {
    # UTF-8 without a byte-order mark.
    [IO.File]::WriteAllText($Config, $newSettings + "`r`n", (New-Object Text.UTF8Encoding $false))
    if ($newSecret) {
      Write-Host ''
      Write-Host 'New bridge secret created. Put it in Vercel as PICKUP_BRIDGE_SECRET (Production), then redeploy:' -ForegroundColor Yellow
      Write-Host ''
      Write-Host "  $secret"
      Write-Host ''
      Write-Host 'Any other computer running the print bridge stops working until it gets this secret too.'
    }
  }

  Write-Host ''
  Write-Host 'Checking the settings, the label printer and the app...'
  & $Node --use-system-ca $Bridge --check --config $Config
  $checked = $LASTEXITCODE
  if ($checked -eq 1) {
    throw 'The settings could not be used. Run Setup.cmd -Reconfigure to enter them again.'
  } elseif ($checked -eq 2) {
    Write-Host 'The bridge will keep trying, but fix the label printer before a pickup.' -ForegroundColor Yellow
  } elseif ($checked -eq 3) {
    Write-Host 'The bridge will keep trying, but labels will not print until the app accepts it.' -ForegroundColor Yellow
  } elseif ($checked -ne 0) {
    throw "The bridge could not run on this PC (exit $checked)."
  }

  # --use-system-ca: trust the certificates Windows trusts, which matters when antivirus
  # software inspects secure connections.
  $action = New-ScheduledTaskAction -Execute $Node -WorkingDirectory $Dir `
    -Argument "--use-system-ca `"$Bridge`" --config `"$Config`" --log `"$Log`""
  # At startup, plus a check every 5 minutes that starts it again if it ever stopped.
  $atStartup = New-ScheduledTaskTrigger -AtStartup
  $every5 = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5) `
    -RepetitionDuration (New-TimeSpan -Days 3650)
  # The SYSTEM account by its SID, so this works on Windows in any language.
  $system = (New-Object Security.Principal.SecurityIdentifier 'S-1-5-18').Translate([Security.Principal.NTAccount]).Value
  $principal = New-ScheduledTaskPrincipal -UserId $system -LogonType ServiceAccount -RunLevel Highest
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
    -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1)
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $atStartup, $every5 -Principal $principal `
    -Settings $settings -Description 'Sends pickup labels from the FRFS app to the Zebra label printer.' -Force | Out-Null
  Enable-ScheduledTask -TaskName $TaskName | Out-Null
  # Make sure no copy with the old settings is still running before starting the new one.
  Stop-Bridge
  Start-ScheduledTask -TaskName $TaskName
  $completed = $true

  Start-Sleep -Seconds 3
  Write-Host ''
  if (Test-BridgeRunning) {
    Write-Host 'Print bridge installed and running.' -ForegroundColor Green
  } else {
    Write-Host 'Print bridge installed, but it is not running yet. Look at the log:' -ForegroundColor Yellow
  }
  Write-Host "Log: $Log"
  Write-Host 'It starts whenever this PC starts, even before anyone signs in.'
  Write-Host 'While a pickup is open it keeps the PC and its screen awake.'
  Write-Host 'Keep it plugged in during pickups. Closing a laptop lid still puts it to sleep.'

  # PCs with Modern Standby can drop off Wi-Fi when the screen turns off; say so.
  $sleepStates = (& powercfg.exe /a 2>$null) -join "`n"
  if ($sleepStates -match 'S0 Low Power Idle') {
    Write-Host ''
    Write-Host 'This PC uses Modern Standby. The bridge keeps the screen on during a pickup, but to be' -ForegroundColor Yellow
    Write-Host 'safe set Settings > System > Power > Screen to never turn off when plugged in.' -ForegroundColor Yellow
  }
  Finish 0
} catch {
  Write-Host ''
  Write-Host "Setup stopped: $($_.Exception.Message)" -ForegroundColor Red
  Resume-OldBridge
  Finish 1
} finally {
  # Also covers Ctrl+C, which skips the catch block.
  Resume-OldBridge
}
