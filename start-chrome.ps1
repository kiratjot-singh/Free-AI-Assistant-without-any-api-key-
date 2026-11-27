# Launch Chrome with Remote Debugging for Gemini Local API
$chromePaths = @(
    "C:\Program Files\Google\Chrome\Application\chrome.exe",
    "C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
    "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
)

$chromeExe = $chromePaths | Where-Object { Test-Path $_ } | Select-Object -First 1

if (-not $chromeExe) {
    Write-Host "[!] Could not locate chrome.exe in standard installation paths." -ForegroundColor Red
    exit 1
}

$profileDir = "$env:LOCALAPPDATA\Google\Chrome\JarvisDebugProfile"
if (-not (Test-Path $profileDir)) {
    New-Item -ItemType Directory -Path $profileDir -Force | Out-Null
}

Write-Host "====================================================" -ForegroundColor Cyan
Write-Host "  LAUNCHING CHROME FOR GEMINI REMOTE DEBUGGING (9233)" -ForegroundColor Cyan
Write-Host "====================================================" -ForegroundColor Cyan
Write-Host "[*] Chrome: $chromeExe" -ForegroundColor Gray
Write-Host "[*] Debug Port: 9233" -ForegroundColor Yellow
Write-Host "[*] Opening https://gemini.google.com/app" -ForegroundColor Green

Start-Process -FilePath $chromeExe -ArgumentList "--remote-debugging-port=9233", "--user-data-dir=`"$profileDir`"", "https://gemini.google.com/app"

Write-Host "[OK] Chrome started. Ensure you are signed into Google Gemini." -ForegroundColor Green
