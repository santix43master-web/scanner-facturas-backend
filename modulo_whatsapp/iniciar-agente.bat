@echo off
title Relay Agente WhatsApp
cd /d "%~dp0"
echo ============================================
echo   RELAY AGENTE WhatsApp - OpenCode
echo   Ventana abierta = agente activo.
echo   Para cerrar: X o Ctrl+C
echo ============================================
node agente-relay.js
pause
