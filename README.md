# MaggotClaw Games

Windows-first project hub, Reader Mode, and no-API-key Voice Companion for
MaggotClaw Games. The Long Rot is the first project used inside the app; it is
not permanently built into the finished product.

Current installed development version: `1.28.0-beta`.

For the complete current state, decisions, live-test results, and ordered next
steps, read `D:\BLUEPRINTS\instar Blueprint.md` (section 0.1 first). The old
`docs\` folder (July 2026 status and hand-off prompts) was folded into that
blueprint on 2026-10-13.

## Current application modes

1. **Main MaggotClaw Games hub** â€” profile, settings, project selection, and
   entry into the other modes. The multi-project dashboard is planned but not
   implemented yet.
2. **Reader Mode** â€” Reader Copy selection, local caching, sentence playback,
   durable reading position, comments, recovery, and comment review.
3. **Voice Companion** â€” free offline speech recognition into the ordinary
   installed Claude, ChatGPT, Codex, or Antigravity IDE Windows app, automatic
   Send, response detection, and local neural reply reading.

Normal Voice Companion use requires no AI API key. It uses the user's existing
signed-in desktop sessions. Vosk handles local speech recognition and Piper
handles local neural reading. The older API experiment remains legacy code and
must not become the default path.

## AI door (MCP)

`door/` is Instar's door for AIs: a local, read-only MCP server over stdio,
no dependencies, nothing leaves the PC. Tools: `status`, `list_chapters`,
`read_chapter`. It reads the project workspace the program downloads
(`Documents\MaggotClaw Games\<project>`).

Add to any MCP client's config:

```json
"instar": { "command": "node", "args": ["--no-warnings", "<this folder>\\door\\server.ts"] }
```

Command-line twin: `npm run door -- --json status`, `... chapters`,
`... read 1 [reader|draft|blueprint|segment] [segment]`.
Plan and rules: `D:\BLUEPRINTS\instar Blueprint.md` section 5.3.

## Build and verification

```powershell
npm install
npm run check
npm test
cargo test --manifest-path src-tauri/Cargo.toml -j 1
npm run desktop:build
```

The configured Windows build writes the NSIS installer under
`C:\maggotclaw-temp\target\release\bundle\nsis\`. The current installer is
`MaggotClaw Games_1.28.0-beta_x64-setup.exe`. Development installers are
unsigned.

## Local project workspace

The Projects screen can prepare a local workspace under
`Documents\MaggotClaw Games Projects\The Long Rot`, recursively download
supported text files, preserve exact local originals, create Markdown copies
for AI work, and back up an old local original before replacing it with a new
Dropbox revision. Dropbox uploads are deliberately disabled.

Word, PDF, image, and other binary files are listed in the local inventory but
cannot be downloaded until the MCP gains a safe binary-download operation.

The project selector currently contains The Long Rot and Project Zero Author.
The Long Rot workspace is prepared locally; Project Zero Author is selectable
but its workspace and remote source are not configured yet.

## Safety boundaries

- Never commit or display MCP bearer tokens, Dropbox credentials, PINs, or API
  keys.
- Voice Companion must never send when the target app or composer cannot be
  identified confidently.
- Reader Mode remains read-only toward official project files until a separate
  approval/upload workflow is built.
- Live MCP/Dropbox access must be reverified before relying on it; the last
  recorded local connection used an expired temporary Dropbox token.
- Do not treat brainstorming or AI conversation as approved project canon.
