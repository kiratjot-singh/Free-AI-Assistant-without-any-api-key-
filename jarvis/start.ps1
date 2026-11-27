# Start Jarvis Personal AI Agent (Windows PowerShell)
$ErrorActionPreference = "Stop"

# Ensure standard Node.js is prioritized in PATH
$env:PATH = "C:\Program Files\nodejs;" + $env:PATH

Write-Host "==========================================" -ForegroundColor Cyan
Write-Host "   JARVIS - PERSONAL AI AGENT STARTUP     " -ForegroundColor Cyan
Write-Host "==========================================" -ForegroundColor Cyan

# Check if Gemini endpoint is running
$geminiUrl = "http://localhost:5000"
try {
    $res = Invoke-RestMethod -Uri $geminiUrl -TimeoutSec 3 -ErrorAction SilentlyContinue
    Write-Host "[OK] Detected Gemini Local API running on port 5000" -ForegroundColor Green
} catch {
    Write-Host "[!] Note: Gemini Endpoint at http://localhost:5000 was not detected." -ForegroundColor Yellow
    Write-Host "    Make sure to run 'node server.js' in the parent folder if you want full AI reasoning." -ForegroundColor Yellow
    Write-Host "    Jarvis will start and wait for the Gemini endpoint." -ForegroundColor Yellow
}

# Start Jarvis
Write-Host "[*] Starting Jarvis on http://localhost:5001..." -ForegroundColor Cyan
Set-Location -Path $PSScriptRoot
node src/server.js
