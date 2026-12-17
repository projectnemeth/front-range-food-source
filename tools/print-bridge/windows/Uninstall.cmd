@echo off
rem Removes the FRFS print bridge. Double-click to run.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0uninstall.ps1" %*
