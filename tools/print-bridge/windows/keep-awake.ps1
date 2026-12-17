# Started by the print bridge while a pickup is open: asks Windows not to sleep until the
# bridge closes this script's input (or exits). The display may still turn off.
$ErrorActionPreference = 'Stop'
$power = Add-Type -Name Power -Namespace FrfsBridge -PassThru -MemberDefinition @'
[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint flags);
'@
# ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED, held until this thread ends.
# The display flag matters on PCs with Modern Standby, which can otherwise drop into
# standby (and off Wi-Fi) when the screen turns off, even with the system flag held.
if ($power::SetThreadExecutionState([uint32]2147483651) -eq 0) { exit 3 }
[void][Console]::In.ReadLine()
