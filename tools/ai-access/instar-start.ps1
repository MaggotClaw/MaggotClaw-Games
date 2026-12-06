# Instar start 1.0.0 (MaggotClaw Games, 2026-12-06). Opens the Instar desktop program so an AI can look in.
# It sets a debug port for this one start only, bound to 127.0.0.1, so nothing outside this PC can reach it.
# Then: node instar-look.mjs text   (or shot, eval, click). Close Instar and open it normally to shut the port.
param([int]$Port = 9333, [string]$Exe = "$env:LOCALAPPDATA\Instar\maggotclaw-games.exe")
if (-not (Test-Path $Exe)) { Write-Error "Instar is not installed at $Exe. Install it from maggotclawgames.com/#/instar, or pass -Exe <path to the program>."; exit 2 }
$running = Get-Process -Name ([IO.Path]::GetFileNameWithoutExtension($Exe)) -ErrorAction SilentlyContinue
if ($running) {
  try { Invoke-RestMethod "http://127.0.0.1:$Port/json/version" -TimeoutSec 2 | Out-Null; "Instar is already open with its look-in port $Port."; exit 0 }
  catch { Write-Error "Instar is already open without its look-in port. Close it first (its own window, X), then run this again."; exit 3 }
}
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=$Port --remote-allow-origins=http://127.0.0.1:$Port"
$p = Start-Process $Exe -PassThru
for ($i = 0; $i -lt 30; $i++) {
  Start-Sleep -Milliseconds 500
  try { Invoke-RestMethod "http://127.0.0.1:$Port/json/version" -TimeoutSec 2 | Out-Null; "Instar is open (process $($p.Id)) with its look-in port $Port on 127.0.0.1."; exit 0 } catch {}
}
Write-Error "Instar started (process $($p.Id)) but its look-in port $Port did not answer within 15 seconds."; exit 4
