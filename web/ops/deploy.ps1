# Deploy Web Instar to the Contabo server 13.140.239.223 (relay-tools-contabo, 2026-12-03) (instar.maggotclawgames.com). Run from MCG:  powershell -File web\ops\deploy.ps1
# Builds web/dist (npm run web:build), ships it, installs to /opt/instar-web with a rollback tar and a state backup
# in /root, installs the unit, restarts, and checks health + that the sign-in gate answers 401.
# One-time before the first deploy: box_setup.sh, then caddy_add.sh after it (Instar Blueprint 5.4).
$ErrorActionPreference = 'Stop'
$repo  = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$tools = Join-Path (Resolve-Path (Join-Path $repo '..\..\..\..')) 'VaultMag\relay-tools-contabo'
$tmp   = Join-Path $env:TEMP "instar-web-deploy-$(Get-Date -Format yyyyMMddHHmmss)"
New-Item -ItemType Directory $tmp | Out-Null
Push-Location $repo
try {
  npm run web:build
  if ($LASTEXITCODE -ne 0) { throw "web:build failed" }
  tar -czf "$tmp\instar-web-upload.tgz" -C "$repo\web\dist" .
  & "$tools\vm-scp.cmd" "$tmp\instar-web-upload.tgz" "/root/instar-web-upload.tgz"
  cmd /c "type `"$repo\web\ops\remote_install.sh`" | `"$tools\vm-relay-ssh.cmd`" `"bash -s`""
  Write-Host "deployed Web Instar from $(git rev-parse --short HEAD)"
} finally { Pop-Location; Remove-Item -Recurse -Force $tmp }
