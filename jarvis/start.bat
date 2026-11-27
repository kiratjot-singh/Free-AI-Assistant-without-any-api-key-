@echo off
set PATH=C:\Program Files\nodejs;%PATH%
echo ==========================================
echo    JARVIS - PERSONAL AI AGENT STARTUP
echo ==========================================
cd /d "%~dp0"
node src/server.js
pause
