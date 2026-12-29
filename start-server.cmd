@echo off
cd /d "%~dp0"
powershell.exe -NoProfile -WindowStyle Hidden -Command "$p='%~dp0server.py'; if (-not (Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.Name -like 'python*' -and $_.CommandLine -and $_.CommandLine.IndexOf($p, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 })) { Start-Process -FilePath '%~dp0.receipt-runtime\python\python.exe' -ArgumentList ([char]34 + $p + [char]34) -WorkingDirectory '%~dp0' -WindowStyle Hidden -RedirectStandardOutput '%~dp0.receipt-runtime\server.log' -RedirectStandardError '%~dp0.receipt-runtime\server.err.log' }"
