# Parada de emergencia del agente WhatsApp.
# Mata SOLO lo del relay:
#   1) el relay (node agente-relay.js)
#   2) una ejecucion en curso del agente (opencode-cli run --session ...)
# NUNCA toca el "opencode-cli serve --service" del desktop de OpenCode.

$algo = $false

$relays = Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -like '*agente-relay*' }
foreach ($p in $relays) {
  Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
  Write-Host "  relay detenido (PID $($p.ProcessId))"
  $algo = $true
}

$runs = Get-CimInstance Win32_Process -Filter "Name='opencode-cli.exe'" |
  Where-Object { $_.CommandLine -like '*run --session*' }
foreach ($p in $runs) {
  Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
  Write-Host "  ejecucion en curso detenida (PID $($p.ProcessId)) - la pantalla deja de moverse"
  $algo = $true
}

if (-not $algo) { Write-Host "  no habia nada corriendo." }
Write-Host "Agente detenido."
