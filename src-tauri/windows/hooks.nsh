; Included by Tauri's NSIS installer script (bundle > windows > nsis > installerHooks in tauri.conf.json).
; Tauri's template writes no CompanyName into the setup file's details, so Windows, winget and the Store showed no
; publisher. Same name as bundle.publisher.
VIAddVersionKey "CompanyName" "MaggotClaw Games LLC"
