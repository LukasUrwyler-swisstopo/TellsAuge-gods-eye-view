@echo off
rem Verknuepfung "Tell's Auge" im Projektordner neu anlegen, z.B. nach dem
rem Umbenennen oder Verschieben des Ordners (sie speichert absolute Pfade).
cd /d "%~dp0.."
set SCRIPT=%~dp0..\tells-eye-view\scripts\build-tell-logo.py
where py >nul 2>nul
if %errorlevel%==0 (
    py -3 "%SCRIPT%" --shortcut
) else (
    python "%SCRIPT%" --shortcut
)
pause
