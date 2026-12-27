@echo off
setlocal
pushd "%~dp0" || exit /b 1
set "PATH=%CD%\local-dev\node_modules\.bin;%PATH%"
call local-dev\desktop.cmd
set "RESULT=%ERRORLEVEL%"
popd
exit /b %RESULT%
