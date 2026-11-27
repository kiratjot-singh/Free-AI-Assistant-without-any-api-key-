@echo off
setlocal
echo ====================================================
echo  LAUNCHING GOOGLE CHROME FOR GEMINI REMOTE DEBUGGING
echo ====================================================

set "CHROME_EXE=C:\Program Files\Google\Chrome\Application\chrome.exe"
if not exist "%CHROME_EXE%" set "CHROME_EXE=C:\Program Files (x86)\Google\Chrome\Application\chrome.exe"
if not exist "%CHROME_EXE%" set "CHROME_EXE=%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe"

if not exist "%CHROME_EXE%" (
    echo [!] Could not locate chrome.exe in standard paths.
    pause
    exit /b 1
)

set "PROFILE_DIR=%LOCALAPPDATA%\Google\Chrome\JarvisDebugProfile"
if not exist "%PROFILE_DIR%" mkdir "%PROFILE_DIR%"

echo [*] Chrome executable: %CHROME_EXE%
echo [*] Remote debugging port: 9233
echo [*] Profile directory: %PROFILE_DIR%
echo [*] Opening https://gemini.google.com/app ...
echo.

start "" "%CHROME_EXE%" --remote-debugging-port=9233 --user-data-dir="%PROFILE_DIR%" "https://gemini.google.com/app"

echo [OK] Chrome started! Log into Gemini in the opened window.
echo      Your server.js on port 5000 will now communicate with it seamlessly.
