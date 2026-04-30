@echo off
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "D:\A-work\model-project\Ycode-desk\start-model-service.ps1" %*
pause
