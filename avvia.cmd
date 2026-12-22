@echo off
cd /d "%~dp0"
title ValmoraMyTask
npm.cmd run dev
echo.
echo Server fermati. Premi un tasto per chiudere.
pause >nul
