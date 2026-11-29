@echo off
rem Tell's Auge starten (Doppelklick hier oder auf die Verknuepfung "Tell's Auge"
rem im Projektordner). Parameter werden an ..\main\main.py weitergereicht,
rem z.B.  TellsAuge.bat --update   oder   TellsAuge.bat --port 5000
title Tell's Auge
rem Arbeitsordner: der Projektordner (eine Ebene ueber bat\).
cd /d "%~dp0.."

where py >nul 2>nul
if %errorlevel%==0 (
    py -3 "%~dp0..\main\main.py" %*
) else (
    python "%~dp0..\main\main.py" %*
)

rem Fenster bei Fehler offen lassen, damit die Meldung lesbar bleibt
if errorlevel 1 pause
