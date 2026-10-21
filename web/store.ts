// Web Instar - the disk. Everything lives under one data folder
// (/var/lib/instar on the server, never under the public /srv/site):
//
//   book/                 the copy of the book the author's PC sends up
//     .mcg-project/manifest.json, 01 Originals/..., 03 AI Context/...
//   proposed-changes/     proposed text, one file per proposal (C01/...)
//   state/instar.json     people, invites, sessions, tokens, locks,
//                         comments, proposals, the change log
//
// The state file is re-read whenever it changes on disk, so the command-line
// admin (`server.mjs adm ...`) and the running service never overwrite each
// other's work. Writes are atomic (temp file + rename).

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { checkBundle, normalizeState, WebError, type State } from "./core.ts";

// localBook: on a PC, read the program's own workspace folder as the book,
// read-only (uploads are then refused, so it can never be replaced).
export function createStore(dataDir: string, localBook?: string) {
  const root = resolve(dataDir);
  const bookDir = localBook ? resolve(localBook) : join(root, "book");
  const proposalsDir = join(root, "proposed-changes");
  const stateFile = join(root, "state", "instar.json");
  for (const d of [root, join(root, "state"), proposalsDir]) mkdirSync(d, { recursive: true, mode: 0o700 });

  let cached: State | null = null;
  let cachedStamp = "";
  const stampOf = () => { try { const s = statSync(stateFile); return `${s.mtimeMs}:${s.size}`; } catch { return "none"; } };

  function load(): State {
    const stamp = stampOf();
    if (cached && stamp === cachedStamp) return structuredClone(cached);
    let state: State;
    if (stamp === "none") state = normalizeState(null);
    else {
      // A file that is there but unreadable stops everything rather than starting
      // empty, so nobody can be re-invited as owner by accident (Tether's rule).
      const text = readFileSync(stateFile, "utf8");
      state = normalizeState(JSON.parse(text));
    }
    cached = state; cachedStamp = stamp;
    return structuredClone(state);
  }

  function save(state: State) {
    atomicWrite(stateFile, JSON.stringify(state, null, 1));
    cached = structuredClone(state); cachedStamp = stampOf();
  }

  // A path inside a folder, or null if it would climb out.
  function inside(base: string, relative: string): string | null {
    const full = resolve(base, relative.replace(/\\/g, "/"));
    return full.startsWith(base + sep) ? full : null;
  }

  function readBook(relative: string): string | null {
    const full = inside(bookDir, relative);
    if (!full) return null;
    try { return readFileSync(full, "utf8"); } catch { return null; }
  }

  function writeProposal(relative: string, text: string) {
    const full = inside(proposalsDir, relative);
    if (!full) throw new Error("bad proposal path");
    mkdirSync(dirname(full), { recursive: true, mode: 0o700 });
    atomicWrite(full, text);
  }

  function readProposal(relative: string): string | null {
    const full = inside(proposalsDir, relative);
    if (!full) return null;
    try { return readFileSync(full, "utf8"); } catch { return null; }
  }

  // Replace the book copy with a new upload in one step: write it beside the
  // old one, then swap folders. A failed upload leaves the old copy untouched.
  function applySync(raw: unknown): { files: number; bytes: number; manifestEntries: number } {
    if (localBook) throw new WebError("This server reads a book folder on this PC directly; it does not take uploads.", 409);
    const bundle = checkBundle(raw);
    const next = join(root, `book.next-${process.pid}-${Date.now()}`);
    let bytes = 0;
    try {
      for (const [relative, text] of Object.entries(bundle.files)) {
        const full = inside(next, relative);
        if (!full) throw new Error(`bad path ${relative}`);
        mkdirSync(dirname(full), { recursive: true, mode: 0o700 });
        writeFileSync(full, text, { mode: 0o600 });
        bytes += Buffer.byteLength(text);
      }
      mkdirSync(join(next, ".mcg-project"), { recursive: true, mode: 0o700 });
      writeFileSync(join(next, ".mcg-project", "manifest.json"), JSON.stringify(bundle.manifest, null, 1), { mode: 0o600 });
      const old = join(root, `book.old-${process.pid}-${Date.now()}`);
      if (existsSync(bookDir)) renameSync(bookDir, old);
      renameSync(next, bookDir);
      rmSync(old, { recursive: true, force: true });
    } catch (err) {
      rmSync(next, { recursive: true, force: true });
      throw err;
    }
    return { files: Object.keys(bundle.files).length, bytes, manifestEntries: bundle.manifest.files.length };
  }

  return { root, bookDir, readOnlyBook: !!localBook, proposalsDir, stateFile, load, save, readBook, writeProposal, readProposal, applySync };
}

export type Store = ReturnType<typeof createStore>;

function atomicWrite(file: string, text: string) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, text, { mode: 0o600 });
  renameSync(tmp, file);
}
