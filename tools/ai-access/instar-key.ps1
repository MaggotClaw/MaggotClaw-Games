# Instar AI key helper 1.0.0 (MaggotClaw Games, 2026-12-06)
# Keeps one Instar read key in Windows Credential Manager (encrypted for this Windows user only)
# and hands it to Claude Code as an HTTP header. The key is never written to a file or a config.
#
#   instar-key.ps1 -Save            read the key from the clipboard (or stdin with -FromStdin) and store it
#   instar-key.ps1                  print {"Authorization":"Bearer <key>"} for Claude Code's headersHelper
#   instar-key.ps1 -Check           say whether a key is stored, without showing it
#   instar-key.ps1 -Remove          forget the key on this PC (revoke it on the People page too)
#
# Credential Manager entry: "Instar AI key (MCG chats)" (Windows key icon, Credential Manager, Windows Credentials).
param([switch]$Save, [switch]$FromStdin, [switch]$Check, [switch]$Remove, [string]$Target = "Instar AI key (MCG chats)")
$ErrorActionPreference = "Stop"

Add-Type -Namespace MaggotClaw -Name Cred -MemberDefinition @'
[StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
public struct CREDENTIAL {
  public int Flags; public int Type; public string TargetName; public string Comment;
  public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
  public int CredentialBlobSize; public IntPtr CredentialBlob; public int Persist;
  public int AttributeCount; public IntPtr Attributes; public string TargetAlias; public string UserName;
}
[DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
public static extern bool CredRead(string target, int type, int flags, out IntPtr cred);
[DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
public static extern bool CredWrite(ref CREDENTIAL cred, int flags);
[DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
public static extern bool CredDelete(string target, int type, int flags);
[DllImport("advapi32.dll")]
public static extern void CredFree(IntPtr cred);
'@

function Read-InstarKey {
  $p = [IntPtr]::Zero
  if (-not [MaggotClaw.Cred]::CredRead($Target, 1, 0, [ref]$p)) { return $null }
  try {
    $c = [Runtime.InteropServices.Marshal]::PtrToStructure($p, [type][MaggotClaw.Cred+CREDENTIAL])
    return [Runtime.InteropServices.Marshal]::PtrToStringUni($c.CredentialBlob, $c.CredentialBlobSize / 2)
  } finally { [MaggotClaw.Cred]::CredFree($p) }
}

if ($Save) {
  $key = if ($FromStdin) { [Console]::In.ReadToEnd() } else { Get-Clipboard -Raw }
  $key = "$key".Trim()
  if ($key -notmatch '^[A-Za-z0-9_\-]{20,200}$') { Write-Error "That does not look like an Instar key. Copy the key from the People page first."; exit 2 }
  $bytes = [Text.Encoding]::Unicode.GetBytes($key)
  $blob = [Runtime.InteropServices.Marshal]::AllocHGlobal($bytes.Length)
  try {
    [Runtime.InteropServices.Marshal]::Copy($bytes, 0, $blob, $bytes.Length)
    $c = New-Object MaggotClaw.Cred+CREDENTIAL
    $c.Type = 1; $c.TargetName = $Target; $c.UserName = "instar"; $c.Persist = 2
    $c.Comment = "Instar read key for AI chats. Revoke it on the Instar People page."
    $c.CredentialBlob = $blob; $c.CredentialBlobSize = $bytes.Length
    if (-not [MaggotClaw.Cred]::CredWrite([ref]$c, 0)) { Write-Error "Windows would not store the key (error $([Runtime.InteropServices.Marshal]::GetLastWin32Error()))."; exit 1 }
  } finally { [Runtime.InteropServices.Marshal]::FreeHGlobal($blob) }
  if (-not $FromStdin) { Set-Clipboard -Value " "; "Stored in Credential Manager as `"$Target`". The clipboard was cleared." } else { "Stored in Credential Manager as `"$Target`"." }
  exit 0
}
if ($Remove) {
  if ([MaggotClaw.Cred]::CredDelete($Target, 1, 0)) { "Removed `"$Target`" from this PC. Revoke it on the Instar People page too." } else { "No key stored under `"$Target`"." }
  exit 0
}
$key = Read-InstarKey
if ($Check) { if ($key) { "A key is stored under `"$Target`" ($($key.Length) characters)." ; exit 0 } else { "No key stored under `"$Target`". Run instar-key.ps1 -Save." ; exit 1 } }
if (-not $key) { [Console]::Error.WriteLine("No Instar key on this PC. Make a read-only AI key on the Instar People page, copy it, then run instar-key.ps1 -Save."); exit 1 }
'{"Authorization":"Bearer ' + $key + '"}'
