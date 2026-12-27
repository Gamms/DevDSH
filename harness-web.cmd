@echo off
setlocal
pushd "%~dp0" || exit /b 1
set "DEVDSH_EXTENSIONS=%CD%\local-dev"
if not defined DSH_HOME set "DSH_HOME=%LOCALAPPDATA%\DevDSH\home"
set "PATH=%DEVDSH_EXTENSIONS%\node_modules\.bin;%PATH%"
if not exist "apps\cli\lib\bin.js" (
    echo Build DevDSH first. See README.md
    popd
    exit /b 1
)
node local-dev\prepare.mjs || goto failed
node apps\cli\lib\bin.js web --patch "%DSH_HOME%\profiles\web\devdsh.patch.yml" --no-open %*
set "RESULT=%ERRORLEVEL%"
popd
exit /b %RESULT%
:failed
popd
exit /b 1
