@echo off
rem One scheduled batch: the five sources left alone the longest (see scripts\schedule.ps1).
rem Output of the last run goes to collect.log in the data folder.
cd /d "%~dp0.."
if not defined WORKLOOKER_DATA_DIR set WORKLOOKER_DATA_DIR=data
if not exist "%WORKLOOKER_DATA_DIR%" mkdir "%WORKLOOKER_DATA_DIR%"
node node_modules\tsx\dist\cli.mjs src\index.ts --batch 5 > "%WORKLOOKER_DATA_DIR%\collect.log" 2>&1
