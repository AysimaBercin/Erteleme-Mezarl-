@echo off
setlocal
cd /d "%~dp0"
node -e "fetch('http://127.0.0.1:4187/api/stats').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
if errorlevel 1 (
  start "Erteleme Mezarligi - Yerel Demo" /min node demo.js
  timeout /t 2 /nobreak >nul
)
start "" "http://127.0.0.1:4187/"
endlocal
