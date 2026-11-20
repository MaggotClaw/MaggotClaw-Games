// Send the book up to Web Instar, and bring proposed changes down.
// Runs on the author's PC with plain Node (22.18+ strips the types):
//
//   npm run web:sync                 send the book, then pull proposals
//   npm run web:sync -- --dry-run    show what would be sent, send nothing
//
// What goes up: only chapter files and the Codex, as text - read straight
// from the desktop book folder (web/bookfolder.ts; Word files as their text),
// or with --workspace from the program's own copy (`01 Originals` for .txt,
// `03 AI Context` for Word).
// The People, Readers and Collaborators folders never leave the PC
// (web/core.ts isSyncable; the server refuses anything else too).
//
// What comes down: every proposed change people or AIs made on the web that
// is waiting or approved, written into the workspace's own
// `04 Proposed Changes\web\` folder. Nothing is ever written into
// `01 Originals` or the desktop book folder - a person applies a change.
//
// Settings: INSTAR_WEB_URL (default https://instar.maggotclawgames.com),
// INSTAR_SYNC_TOKEN or the file %USERPROFILE%\.instar\sync-token (the "sync"
// token the owner makes on the web page or with `adm token --kind sync`),
// INSTAR_WORKSPACE (default: the program's workspace).

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { parseManifest, readCandidates } from "../door/core.ts";
import { isSyncable } from "./core.ts";
import { bundleFromBookFolder } from "./bookfolder.ts";

const env = process.env;
const home = env.USERPROFILE || homedir();
const project = env.INSTAR_PROJECT || "The Long Rot";
const url = (env.INSTAR_WEB_URL || "https://instar.maggotclawgames.com").replace(/\/$/, "");
const dryRun = process.argv.includes("--dry-run");

// The program's rule (project_workspace.rs workspace_root), then where the
// workspace was found on 2026-10-20 (inside the desktop book folder).
function workspace(): string {
  if (env.INSTAR_WORKSPACE) return env.INSTAR_WORKSPACE;
  const candidates = [join(home, "Documents", "MaggotClaw Games", project), join(home, "Desktop", project, project)];
  return candidates.find((c) => existsSync(join(c, ".mcg-project", "manifest.json"))) ?? candidates[0];
}

function token(): string {
  if (env.INSTAR_SYNC_TOKEN) return env.INSTAR_SYNC_TOKEN.trim();
  const file = join(home, ".instar", "sync-token");
  if (existsSync(file)) return readFileSync(file, "utf8").trim();
  return "";
}

// Default (2026-10-21): read the desktop book folder itself - the master copy.
// --workspace: read the program's own workspace copy instead (the 10-20 way).
const useWorkspace = process.argv.includes("--workspace");
// Where the book lives on this PC: INSTAR_BOOK_FOLDER, else the one line in %USERPROFILE%\.instar\book-folder
// (kept outside the repo so no private path is in the code; 2026-11-20, the book moved off the Desktop), else Desktop.
const bookFolderFile = join(home, ".instar", "book-folder");
const bookFolder = env.INSTAR_BOOK_FOLDER
  || (existsSync(bookFolderFile) ? readFileSync(bookFolderFile, "utf8").replace(/^﻿/, "").trim() : "")
  || join(home, "Desktop", project);
const ws = workspace();
const files: Record<string, string> = {};
const entries: unknown[] = [];
let bundle: { manifest: object; files: Record<string, string> };
let source: string;
if (!useWorkspace) {
  if (!existsSync(bookFolder)) { process.stderr.write(`No book folder at ${bookFolder}.\n`); process.exit(1); }
  const built = bundleFromBookFolder(bookFolder);
  Object.assign(files, built.bundle.files);
  entries.push(...built.bundle.manifest.files);
  bundle = built.bundle;
  source = bookFolder;
  if (built.skipped.length) process.stdout.write(`Skipped (not chapter/Codex text): ${built.skipped.length} file(s)\n`);
} else {
  const manifestText = (() => { try { return readFileSync(join(ws, ".mcg-project", "manifest.json"), "utf8"); } catch { return null; } })();
  const manifest = parseManifest(manifestText);
  if (!manifest || !manifestText) {
    process.stderr.write(`No Instar workspace at ${ws}. Open Instar and press Update From Book Folder first.\n`);
    process.exit(1);
  }
  const raw = JSON.parse(manifestText.replace(/^﻿/, "")) as { files: Array<{ localRelativePath: string; status: string }> };
  for (const entry of raw.files) {
    if (entry.status !== "downloaded") continue;
    let found = false;
    for (const candidate of readCandidates(entry.localRelativePath)) {
      if (!isSyncable(candidate)) continue;
      try { files[candidate] = readFileSync(join(ws, candidate), "utf8"); found = true; break; } catch { /* next candidate */ }
    }
    if (found) entries.push(entry);
  }
  bundle = { manifest: { ...raw, workspacePath: "server", files: entries }, files };
  source = ws;
}
const bytes = Buffer.byteLength(JSON.stringify(bundle));
process.stdout.write(`${Object.keys(files).length} text files from ${entries.length} chapter/Codex entries (${(bytes / 1e6).toFixed(1)} MB) from ${source}\n`);

if (dryRun) {
  for (const f of Object.keys(files).sort()) process.stdout.write(`  ${f}\n`);
  process.exit(0);
}

const secret = token();
if (!secret) {
  process.stderr.write(`No sync token. Make one on ${url} (People page -> Tokens -> kind "sync") and save it in ${join(home, ".instar", "sync-token")}.\n`);
  process.exit(1);
}

const headers = { authorization: `Bearer ${secret}`, "content-type": "application/json" };
const up = await fetch(`${url}/api/sync`, { method: "POST", headers, body: JSON.stringify(bundle) });
const upBody = await up.json().catch(() => ({})) as Record<string, unknown>;
if (!up.ok) { process.stderr.write(`Send failed: ${up.status} ${String(upBody.error ?? "")}\n`); process.exit(1); }
process.stdout.write(`Sent: ${String(upBody.files)} files on the server.\n`);

const down = await fetch(`${url}/api/sync/proposals`, { headers });
const downBody = await down.json().catch(() => ({})) as { proposals?: Array<{ id: string; file: string; status: string; byName: string; chapter: number; note: string; text: string | null }> };
if (!down.ok) { process.stderr.write(`Could not fetch proposed changes: ${down.status}\n`); process.exit(1); }
let written = 0;
for (const p of downBody.proposals ?? []) {
  const parts = p.file.split("/");
  if (p.text == null || parts.length !== 2 || parts.some((x) => !x || x.includes("..") || /[\\:*?"<>|\u0000-\u001f]/.test(x)) || !p.file.endsWith(".txt")) continue;
  const target = join(ws, "04 Proposed Changes", "web", p.status === "approved" ? "approved" : "waiting", ...parts);
  if (existsSync(target)) continue;
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, `# Proposed on Web Instar by ${p.byName} (${p.status})${p.note ? ` - ${p.note}` : ""}\n\n${p.text}`, "utf8");
  written++;
}
process.stdout.write(`Proposed changes: ${(downBody.proposals ?? []).length} on the server, ${written} new in ${join(ws, "04 Proposed Changes", "web")}\n`);
