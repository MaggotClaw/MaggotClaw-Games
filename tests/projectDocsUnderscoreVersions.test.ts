import { describe, expect, it } from "vitest";
import { compareVersions, parseDoc, type ProjectDocument } from "../src/projectDocs";

// Since 2026-08 some book files are saved with underscores in the version
// ("v4_0", "v1_48"). Before this fix they fell out of their chapter entirely.
const file = (rel: string): ProjectDocument => ({
  dropboxPath: `local:${rel}`,
  localRelativePath: rel,
  revisionId: null,
  byteCount: 1,
  status: "downloaded"
});

describe("underscore versions", () => {
  it("reads a chapter file with an underscore version inside a chapter folder", () => {
    expect(parseDoc(file("Chapter 01/C01-B Blueprint - The Bounty v4_0.txt"))).toMatchObject({
      chapter: 1, typeCode: "B", title: "The Bounty", version: "4.0", folder: "Chapter 01"
    });
    expect(parseDoc(file("Chapter 01/C01-P02 Draft Segment - The Bounty v4_7.txt"))).toMatchObject({
      chapter: 1, typeCode: "P", draftPart: 2, version: "4.7"
    });
  });

  it("reads a codex with an underscore version and ranks it against a dotted one", () => {
    const newer = parseDoc(file("Codex/11 Codex, Locations v1_9.txt"));
    const older = parseDoc(file("Codex/11 Codex, Locations v1.7.txt"));
    expect(newer).toMatchObject({ typeCode: "codex", title: "Locations", version: "1.9" });
    expect(compareVersions(newer.version, older.version)).toBeGreaterThan(0);
    expect(parseDoc(file("Codex/01 Codex, ID Registry v1_48.txt")).version).toBe("1.48");
  });

  it("leaves dotted versions unchanged", () => {
    expect(parseDoc(file("C01-R Reader Copy - The Bounty v9.6.docx")).version).toBe("9.6");
  });
});
