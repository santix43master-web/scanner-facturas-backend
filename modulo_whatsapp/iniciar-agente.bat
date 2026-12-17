@echo off
title Relay Agente WhatsApp
cd /d "%~dp0"
set AGENTE_MODEL=openai/gpt-6-luna-healthcare
echo ============================================
echo   RELAY AGENTE WhatsApp - OpenCode
echo   Modelo: %AGENTE_MODEL%
echo   Ventana abierta = agente activo.
echo   Para cerrar: X o Ctrl+C
echo ============================================
node agente-relay.js
pause
