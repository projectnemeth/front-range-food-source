@echo off
rem Installs or updates the FRFS print bridge. Double-click to run.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup.ps1" %*
