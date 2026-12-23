@echo off
rem Wall Display emulator: sets itself up on the first run, then starts.
setlocal
set "HOMEDIR=%USERPROFILE%\.wall-display-emulator"
set "PY=%HOMEDIR%\python\Scripts"
if exist "%HOMEDIR%\ready-1" goto run
echo Setting up the emulator. This happens once and takes a minute or two...
where py >nul 2>nul || (echo Python is needed. Install it from python.org, then run this again. & pause & exit /b 1)
if not exist "%HOMEDIR%" mkdir "%HOMEDIR%"
py -3 -m venv "%HOMEDIR%\python" || goto failed
"%PY%\python.exe" -m pip install --disable-pip-version-check -r "%~dp0..\pi\requirements.txt" || goto failed
echo ok> "%HOMEDIR%\ready-1"
:run
start "" "%PY%\pythonw.exe" "%~dp0emulator.py"
exit /b 0
:failed
echo Setup did not finish. The message above says why.
pause
exit /b 1
