// Web Instar: the desktop book folder -> sync bundle (web/bookfolder.ts).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { bundleFromBookFolder, docxText } from "../web/bookfolder";

// A one-entry zip (deflated), enough to stand in for a .docx.
function zip(name: string, content: string): Buffer {
  const data = deflateRawSync(Buffer.from(content, "utf8"));
  const n = Buffer.from(name, "utf8");
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8);
  local.writeUInt32LE(data.length, 18); local.writeUInt16LE(n.length, 26);
  const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(8, 10);
  central.writeUInt32LE(data.length, 20); central.writeUInt16LE(n.length, 28); central.writeUInt32LE(0, 42);
  const cdStart = 30 + n.length + data.length;
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10);
  end.writeUInt32LE(46 + n.length, 12); end.writeUInt32LE(cdStart, 16);
  return Buffer.concat([local, n, data, central, n, end]);
}

const DOC = `<w:document><w:body>
<w:p><w:r><w:t>Chapter One</w:t></w:r></w:p>
<mc:AlternateContent><mc:Choice><w:p><w:r><w:t>Box</w:t></w:r></w:p></mc:Choice><mc:Fallback><w:p><w:r><w:t>Box</w:t></w:r></w:p></mc:Fallback></mc:AlternateContent>
<w:p/>
<w:p><w:pPr><w:jc w:val="both"/></w:pPr><w:r><w:t xml:space="preserve">Silas &amp; the </w:t></w:r><w:r><w:t>water.</w:t></w:r></w:p>
</w:body></w:document>`;

describe("docx text", () => {
  it("reads paragraphs, keeps one copy of a text box, decodes entities", () => {
    expect(docxText(zip("word/document.xml", DOC))).toBe("Chapter One\n\nBox\n\n\n\nSilas & the water.");
    expect(docxText(Buffer.from("not a zip"))).toBeNull();
  });
});

describe("book folder bundle", () => {
  it("sends Chapter and Codex text only, Word as 03 AI Context, and drops a title-only .txt beside a .docx", () => {
    const root = mkdtempSync(join(tmpdir(), "instar-bf-"));
    try {
      for (const d of ["Chapter 01", "Codex", "People", "Old Manuscripts"]) mkdirSync(join(root, d));
      writeFileSync(join(root, "Chapter 01", "C01-R Reader Copy - The Bounty v9.7.txt"), "THE LONG ROT\nChapter 01 - The Bounty\nVersion 9.7\n");
      writeFileSync(join(root, "Chapter 01", "C01-R Reader Copy - The Bounty v9.7.docx"), zip("word/document.xml", DOC));
      writeFileSync(join(root, "Chapter 01", "C01-B Blueprint - The Bounty v4_1.txt"), "blueprint");
      writeFileSync(join(root, "Codex", "01 Codex, ID Registry v1.49.txt"), "registry");
      writeFileSync(join(root, "Codex", "Dead File - 01 Codex, ID Registry v1_48.txt"), "old");
      writeFileSync(join(root, "People", "Someone.txt"), "private");
      const { bundle, skipped } = bundleFromBookFolder(root, 1_800_000_000_000);
      expect(Object.keys(bundle.files).sort()).toEqual([
        "01 Originals/Chapter 01/C01-B Blueprint - The Bounty v4_1.txt",
        "01 Originals/Codex/01 Codex, ID Registry v1.49.txt",
        "03 AI Context/Chapter 01/C01-R Reader Copy - The Bounty v9.7.docx.md"
      ]);
      expect(bundle.files["03 AI Context/Chapter 01/C01-R Reader Copy - The Bounty v9.7.docx.md"]).toMatch(/^# C01-R Reader Copy - The Bounty v9.7\n\n<!-- Source: local:Chapter 01\/C01-R .* -->\n\nChapter One/);
      expect((bundle.manifest.files as Array<{ localRelativePath: string }>).map((f) => f.localRelativePath).sort()).toEqual([
        "Chapter 01/C01-B Blueprint - The Bounty v4_1.txt", "Chapter 01/C01-R Reader Copy - The Bounty v9.7.docx", "Codex/01 Codex, ID Registry v1.49.txt"
      ]);
      expect(skipped.some((s) => s.includes("title-only"))).toBe(true);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
