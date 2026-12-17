@echo off
title Parar Agente WhatsApp
echo ============================================
echo   PARANDO AGENTE...
echo ============================================
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0parar-agente.ps1"
echo.
echo Para volver a encender: iniciar-agente.bat
pause
