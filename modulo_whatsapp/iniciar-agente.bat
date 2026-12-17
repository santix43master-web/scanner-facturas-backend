@echo off
title Relay Agente WhatsApp
cd /d "%~dp0"
set AGENTE_MODEL=openai/gpt-6-luna-healthcare
echo Reiniciando (por si ya habia uno corriendo)...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0parar-agente.ps1"
echo ============================================
echo   RELAY AGENTE WhatsApp - OpenCode
echo   Modelo: %AGENTE_MODEL%
echo   Ventana abierta = agente activo.
echo   Para cerrar: X o Ctrl+C
echo ============================================
node agente-relay.js
pause
