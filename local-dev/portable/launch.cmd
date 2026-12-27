@echo off
setlocal
set "ROOT=%~dp0"
set "BUILD="
set /p BUILD=<"%ROOT%current.txt"
if not defined BUILD exit /b 1
set "DSH_DESKTOP_DSH_DIR=%ROOT%versions\%BUILD%"
set "DSH_DESKTOP_PRIMARY_RUNTIME_DIR=%DSH_DESKTOP_DSH_DIR%\primary-runtime"
set "DSH_DESKTOP_PNPM_ENTRY=%DSH_DESKTOP_PRIMARY_RUNTIME_DIR%\dependencies\pnpm\bin\pnpm.mjs"
set "DEVDSH_EXTENSIONS=%DSH_DESKTOP_DSH_DIR%\local-dev"
set "NODEDIR=%DSH_DESKTOP_PRIMARY_RUNTIME_DIR%\dependencies\node\bin"
set "PATH=%NODEDIR%;%DEVDSH_EXTENSIONS%\node_modules\.bin;%DSH_DESKTOP_DSH_DIR%\node_modules\@vscode\ripgrep-win32-x64\bin;%PATH%"
if not exist "%NODEDIR%\node.exe" exit /b 1
if not defined DEVDSH_DATA_ROOT set "DEVDSH_DATA_ROOT=%ROOT%data"
if "%DEVDSH_MODE%"=="manage" (
  "%NODEDIR%\node.exe" "%ROOT%manage.mjs" %*
  exit /b
)
pushd "%DSH_DESKTOP_DSH_DIR%" || exit /b 1
if "%DEVDSH_MODE%"=="desktop" goto desktop
if not defined DSH_HOME set "DSH_HOME=%DEVDSH_DATA_ROOT%\home"
"%NODEDIR%\node.exe" "local-dev\prepare.mjs" || goto failed
"%NODEDIR%\node.exe" "node_modules\@deepseek-ai\dsh\lib\bin.js" web --patch "%DSH_HOME%\profiles\web\devdsh.patch.yml" --no-open %*
goto end
:desktop
if not defined DEVDSH_DESKTOP_ROOT set "DEVDSH_DESKTOP_ROOT=%DEVDSH_DATA_ROOT%\desktop"
set "DSH_HOME=%DEVDSH_DESKTOP_ROOT%\home"
if not defined DEVDSH_ATLASSIAN_PORT set "DEVDSH_ATLASSIAN_PORT=3335"
set "DSH_DESKTOP_OPEN_DEVTOOLS=0"
set "ELECTRON_RUN_AS_NODE="
"%NODEDIR%\node.exe" "local-dev\prepare.mjs" --desktop || goto failed
start "" "%DSH_DESKTOP_DSH_DIR%\electron\electron.exe" "--user-data-dir=%DEVDSH_DESKTOP_ROOT%\browser" "%DSH_DESKTOP_DSH_DIR%\app"
:end
set "code=%errorlevel%"
popd
exit /b %code%
:failed
popd
exit /b 1
