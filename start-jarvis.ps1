# Quick Launcher for Jarvis Agent from Root Workspace
$env:PATH = "C:\Program Files\nodejs;" + $env:PATH
Set-Location -Path "$PSScriptRoot\jarvis"
node src/server.js
