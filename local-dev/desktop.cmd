@echo off
setlocal
set "DEVDSH_EXTENSIONS=%CD%\local-dev"
if not defined DEVDSH_DESKTOP_ROOT set "DEVDSH_DESKTOP_ROOT=%LOCALAPPDATA%\DevDSH\desktop"
set "DSH_HOME=%DEVDSH_DESKTOP_ROOT%\home"
if not defined DEVDSH_ATLASSIAN_PORT set "DEVDSH_ATLASSIAN_PORT=3335"
set "DSH_DESKTOP_PRIMARY_RUNTIME_DIR=%CD%\apps\desktop\.desktop-build\targets\win-x64\runtime\primary-runtime"
set "DSH_DESKTOP_OPEN_DEVTOOLS=0"
set "ELECTRON_RUN_AS_NODE="
if not exist "%DSH_DESKTOP_PRIMARY_RUNTIME_DIR%\runtime.json" (
    echo Desktop runtime missing. See local-dev\README.md
    exit /b 1
)
node local-dev\prepare.mjs --desktop || exit /b 1
start "" "apps\desktop\node_modules\electron\dist\electron.exe" "--user-data-dir=%DEVDSH_DESKTOP_ROOT%\browser" "%CD%\apps\desktop"
