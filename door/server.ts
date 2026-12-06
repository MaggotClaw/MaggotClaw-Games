// Instar's AI door - the server. Runs with plain Node (22.18+ strips the types):
//
//   node --no-warnings door/server.ts                 MCP over stdio (for AIs)
//   node --no-warnings door/server.ts --json status   command-line twin
//
// Connect an AI by adding this to its MCP config (Claude Desktop, Claude Code,
// The Dog Pack ...):
//   "instar": { "command": "node", "args": ["--no-warnings", "<repo>\\door\\server.ts"] }
//
// INSTAR_PROJECT (default "The Long Rot") and INSTAR_WORKSPACE override where
// the book is read from. stdout carries protocol only; anything else goes to
// stderr.

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { createDoor, handleRpc, runCli } from "./core.ts";

const here = dirname(fileURLToPath(import.meta.url));

function programVersion(): string {
  try { return String(JSON.parse(readFileSync(join(here, "..", "package.json"), "utf8")).version); } catch { return "unknown"; }
}

const version = programVersion();
const project = process.env.INSTAR_PROJECT || "The Long Rot";
// The same rule the program's Rust side uses (project_workspace.rs workspace_root).
// Then where the workspace was found on 2026-10-20 (inside the desktop book folder), as web/sync-up.ts does.
const home = process.env.USERPROFILE || homedir();
const candidates = [join(home, "Documents", "MaggotClaw Games", project), join(home, "Desktop", project, project)];
const workspacePath = process.env.INSTAR_WORKSPACE
  || (candidates.find((c) => existsSync(join(c, ".mcg-project", "manifest.json"))) ?? candidates[0]);

const door = createDoor({
  project,
  workspacePath,
  programVersion: version,
  readText(relative) {
    try { return readFileSync(join(workspacePath, relative), "utf8"); } catch { return null; }
  }
});

const args = process.argv.slice(2);
if (args.length) {
  const { code, output } = runCli(door, args);
  process.stdout.write(output + "\n");
  process.exitCode = code;
} else {
  const lines = createInterface({ input: process.stdin });
  lines.on("line", (line) => {
    if (!line.trim()) return;
    let response: object | null;
    try {
      response = handleRpc(door, JSON.parse(line), version);
    } catch {
      response = { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } };
    }
    if (response) process.stdout.write(JSON.stringify(response) + "\n");
  });
  process.stderr.write(`instar door ${version} ready (${workspacePath})\n`);
}
