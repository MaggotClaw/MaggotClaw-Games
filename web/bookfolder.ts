// Web Instar - read the author's desktop book folder (the master copy,
// C:\Users\QinOt\Desktop\The Long Rot\) straight into a sync bundle, so the
// server gets exactly what is on the desktop without first pressing
// "Update From Book Folder" in the program. Read-only: nothing is written here.
//
// Only the "Chapter NN" folders and "Codex" go up (web/core.ts isSyncable has
// the final say; People, Readers, Collaborators, Old Manuscripts, Reader
// Comments and .mcg never leave the PC). Text files go as they are, under
// "01 Originals/"; Word documents go as their text, under "03 AI Context/"
// with ".md" appended - the same layout and wrapper the program writes
// (project_workspace.rs), so door/core.ts reads them unchanged.

import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { isSyncable, type SyncBundle } from "./core.ts";

// ---- a minimal .docx (zip) reader: one file out of the archive ----------------

export function zipEntry(buf: Buffer, wanted: string): Buffer | null {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66_000); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return null;
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count && p + 46 <= buf.length; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) return null;
    const method = buf.readUInt16LE(p + 10);
    const compressed = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    if (name === wanted) {
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const data = buf.subarray(start, start + compressed);
      if (method === 0) return Buffer.from(data);
      if (method === 8) return inflateRawSync(data);
      return null;
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

const decode = (s: string) => s
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&apos;/g, "'")
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&amp;/g, "&");

// The paragraphs of word/document.xml as plain text, one blank line between.
export function docxText(buf: Buffer): string | null {
  const raw = zipEntry(buf, "word/document.xml")?.toString("utf8");
  if (raw == null) return null;
  // Text boxes are stored twice (the drawing and an older VML fallback): keep one.
  const xml = raw.replace(/<mc:Fallback>[\s\S]*?<\/mc:Fallback>/g, "");
  const paragraphs: string[] = [];
  for (const m of xml.matchAll(/<w:p\b[^>]*\/>|<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g)) {
    const inner = m[1] ?? "";
    let text = "";
    for (const t of inner.matchAll(/<w:t\b[^>]*\/>|<w:t\b[^>]*>([\s\S]*?)<\/w:t>|<w:tab\b[^>]*\/>|<w:br\b[^>]*\/>|<w:cr\b[^>]*\/>/g)) {
      const tag = t[0];
      if (tag.startsWith("<w:tab")) text += "\t";
      else if (tag.startsWith("<w:br") || tag.startsWith("<w:cr")) text += "\n";
      else text += decode(t[1] ?? "");
    }
    paragraphs.push(text);
  }
  return paragraphs.join("\n\n");
}

// ---- the bundle ----------------------------------------------------------------

const BOOK_FOLDERS = /^(Chapter \d{2}|Codex)$/;

export function bundleFromBookFolder(bookFolder: string, now = Date.now()): { bundle: SyncBundle; skipped: string[] } {
  const files: Record<string, string> = {};
  const entries: object[] = [];
  const skipped: string[] = [];
  for (const folder of readdirSync(bookFolder).filter((f) => BOOK_FOLDERS.test(f)).sort()) {
    for (const name of readdirSync(join(bookFolder, folder)).sort()) {
      const full = join(bookFolder, folder, name);
      if (!statSync(full).isFile()) continue;
      const rel = `${folder}/${name}`;
      const lower = name.toLowerCase();
      let target: string, text: string | null;
      const raw = readFileSync(full);
      if (lower.endsWith(".txt") || lower.endsWith(".md")) {
        target = `01 Originals/${rel}`;
        text = raw.toString("utf8").replace(/^\uFEFF/, "");
      } else if (lower.endsWith(".docx") && !name.startsWith("~$")) {
        target = `03 AI Context/${rel}.md`;
        const body = docxText(raw);
        text = body == null ? null : `# ${name.replace(/\.docx$/i, "")}\n\n<!-- Source: local:${rel} | Extracted from a Word document -->\n\n${body}`;
      } else { skipped.push(rel); continue; }
      if (text == null || !isSyncable(target)) { skipped.push(rel); continue; }
      files[target] = text;
      const st = statSync(full);
      entries.push({
        dropboxPath: `local:${rel}`, localRelativePath: rel, revisionId: `local-${Math.floor(st.mtimeMs / 1000)}`,
        contentHash: createHash("sha256").update(raw).digest("hex"), downloadedAt: String(Math.floor(now / 1000)),
        byteCount: raw.length, status: "downloaded"
      });
    }
  }
  // A title-only .txt beside a .docx of the same name (e.g. "C01-R Reader Copy -
  // The Bounty v9.7.txt", 386 bytes of heading) would win as "plain text is the
  // master" and hide the real Word text. Leave such placeholders out.
  for (const target of Object.keys(files)) {
    if (!target.startsWith("01 Originals/") || !/\.txt$/i.test(target)) continue;
    const rel = target.slice("01 Originals/".length);
    const docx = `03 AI Context/${rel.replace(/\.txt$/i, ".docx")}.md`;
    if (files[docx] != null && files[target].replace(/[\s═=_-]+/g, " ").trim().length <= 400) {
      delete files[target];
      const i = entries.findIndex((e) => (e as { localRelativePath: string }).localRelativePath === rel);
      if (i >= 0) entries.splice(i, 1);
      skipped.push(`${rel} (title-only placeholder beside the Word file)`);
    }
  }
  return { bundle: { manifest: { files: entries, workspacePath: "server", lastDownloadAt: String(Math.floor(now / 1000)), source: "desktop book folder" }, files }, skipped };
}
