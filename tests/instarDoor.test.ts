import { describe, expect, it } from "vitest";
import { chapterIndex, createDoor, handleRpc, isSafeRelative, readCandidates, runCli } from "../door/core.ts";
import type { ProjectDocument } from "../src/projectDocs";

const doc = (name: string, status = "downloaded"): ProjectDocument => ({
  dropboxPath: `/MaggotClaw Games/The Long Rot/${name}`,
  localRelativePath: name,
  revisionId: null,
  byteCount: 1,
  status
});

const FILES = [
  doc("C01-B Blueprint - The Bounty v2.1.txt"),
  doc("C01-D Chapter Draft - The Bounty v2.1.txt"),
  doc("C01-P01 Draft Segment - The Bounty v3.0.txt"),
  doc("C01-P01 Draft Segment - The Bounty v3.1.txt"),
  doc("C01-P02 Draft Segment - The Bounty v3.1.txt"),
  doc("C01-R Reader Copy - The Bounty v9.5.docx"),
  doc("C01-R Reader Copy - The Bounty v9.5.pdf"),
  doc("C01-R Reader Copy - The Bounty v9.5.txt"),
  doc("C02-R Reader Copy - The Blackwood v2.1.docx"),
  doc("C03-B Blueprint - The Diagnosis Game v1.0.txt", "pending"),
  doc("01 Codex, ID Registry v1.31.txt")
];

function fakeDoor(disk: Record<string, string>, manifest: object | null = { files: FILES, lastDownloadAt: "1784905887" }) {
  const files: Record<string, string> = { ...disk };
  if (manifest) files[".mcg-project/manifest.json"] = "\uFEFF" + JSON.stringify(manifest);
  return createDoor({
    project: "The Long Rot",
    workspacePath: "C:/ws",
    programVersion: "1.28.0-beta",
    readText: (rel) => files[rel] ?? null
  });
}

describe("the chapter index", () => {
  const index = chapterIndex(FILES);

  it("lists only chapters with downloaded readable files, in order", () => {
    expect(index.map((c) => c.chapter)).toEqual([1, 2]);
  });

  it("takes the newest version, and plain text over Word at the same version", () => {
    expect(index[0].reader).toEqual({ file: "C01-R Reader Copy - The Bounty v9.5.txt", version: "9.5", format: "txt" });
    expect(index[0].segments).toEqual([
      { part: 1, file: "C01-P01 Draft Segment - The Bounty v3.1.txt", version: "3.1", format: "txt" },
      { part: 2, file: "C01-P02 Draft Segment - The Bounty v3.1.txt", version: "3.1", format: "txt" }
    ]);
  });

  it("never offers a PDF, which has no readable copy", () => {
    expect(JSON.stringify(index)).not.toContain(".pdf");
    expect(index[1].reader?.format).toBe("docx");
  });

  it("uses the real title, not the Chapter N fallback", () => {
    expect(index[0].title).toBe("The Bounty");
  });
});

describe("reading a chapter", () => {
  it("reads a text original straight from 01 Originals", () => {
    const door = fakeDoor({ "01 Originals/C01-R Reader Copy - The Bounty v9.5.txt": "\uFEFFIt began with a bounty." });
    const result = door.readChapter({ chapter: 1 });
    expect(result).toMatchObject({ part: "reader", version: "9.5", readFrom: "01 Originals/C01-R Reader Copy - The Bounty v9.5.txt", truncated: false });
    expect(result.text).toBe("It began with a bounty.");
  });

  it("reads a Word chapter through its AI Context copy", () => {
    const door = fakeDoor({ "03 AI Context/C02-R Reader Copy - The Blackwood v2.1.docx.md": "Blackwood text" });
    expect(door.readChapter({ chapter: 2 }).text).toBe("Blackwood text");
  });

  it("falls back to the older swapped-extension AI copy", () => {
    const door = fakeDoor({ "03 AI Context/C02-R Reader Copy - The Blackwood v2.1.md": "older copy" });
    expect(door.readChapter({ chapter: 2 }).readFrom).toBe("03 AI Context/C02-R Reader Copy - The Blackwood v2.1.md");
  });

  it("reads a numbered draft segment and asks for the number when missing", () => {
    const door = fakeDoor({ "01 Originals/C01-P02 Draft Segment - The Bounty v3.1.txt": "segment two" });
    expect(door.readChapter({ chapter: 1, part: "segment", segment: 2 }).text).toBe("segment two");
    expect(() => door.readChapter({ chapter: 1, part: "segment" })).toThrow(/1, 2/);
  });

  it("says plainly what is wrong", () => {
    const door = fakeDoor({});
    expect(() => door.readChapter({ chapter: 0 })).toThrow(/whole number/);
    expect(() => door.readChapter({ chapter: 9 })).toThrow(/not in the workspace/);
    expect(() => door.readChapter({ chapter: 2, part: "draft" })).toThrow(/no draft/);
    expect(() => door.readChapter({ chapter: 1, part: "poem" })).toThrow(/part must be/);
    expect(() => door.readChapter({ chapter: 1 })).toThrow(/no readable copy/);
  });

  it("refuses a manifest path that climbs out of the workspace", () => {
    expect(isSafeRelative("../../Windows/win.ini")).toBe(false);
    expect(isSafeRelative("C:/x.txt")).toBe(false);
    expect(isSafeRelative("(Shared Codex)/a.txt")).toBe(true);
    const evil = fakeDoor({}, { files: [doc("../C01-R Reader Copy - X v1.0.txt")] });
    expect(() => evil.readChapter({ chapter: 1 })).toThrow(/outside the workspace/);
  });

  it("knows where to look for each format", () => {
    expect(readCandidates("a\\b.txt")).toEqual(["01 Originals/a/b.txt", "03 AI Context/a/b.txt.md"]);
    expect(readCandidates("b.docx")).toEqual(["03 AI Context/b.docx.md", "03 AI Context/b.md"]);
  });
});

describe("status", () => {
  it("reports the workspace", () => {
    expect(fakeDoor({}).status()).toMatchObject({
      program: "Instar", version: "1.28.0-beta", workspaceFound: true, chapters: 2,
      lastDownloadAt: "2026-07-24T15:11:27.000Z", access: "read-only"
    });
  });

  it("works with no workspace yet, and listing explains the fix", () => {
    const door = fakeDoor({}, null);
    expect(door.status()).toMatchObject({ workspaceFound: false, chapters: 0 });
    expect(() => door.listChapters()).toThrow(/download the project/);
  });
});

describe("the MCP protocol", () => {
  const door = fakeDoor({ "01 Originals/C01-R Reader Copy - The Bounty v9.5.txt": "text" });

  it("initializes with the client's protocol version and the tools capability", () => {
    const res = handleRpc(door, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } }, "1.0") as any;
    expect(res.result.protocolVersion).toBe("2025-03-26");
    expect(res.result.capabilities).toEqual({ tools: {} });
    expect(res.result.serverInfo.name).toBe("instar");
  });

  it("stays silent on notifications", () => {
    expect(handleRpc(door, { jsonrpc: "2.0", method: "notifications/initialized" }, "1.0")).toBeNull();
  });

  it("lists the three read-only tools", () => {
    const res = handleRpc(door, { jsonrpc: "2.0", id: 2, method: "tools/list" }, "1.0") as any;
    expect(res.result.tools.map((t: any) => t.name)).toEqual(["status", "list_chapters", "read_chapter"]);
  });

  it("calls a tool and returns text content", () => {
    const res = handleRpc(door, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "read_chapter", arguments: { chapter: 1 } } }, "1.0") as any;
    expect(JSON.parse(res.result.content[0].text).text).toBe("text");
    expect(res.result.isError).toBeUndefined();
  });

  it("reports tool failures as tool errors, not protocol errors", () => {
    const res = handleRpc(door, { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "read_chapter", arguments: { chapter: 7 } } }, "1.0") as any;
    expect(res.result.isError).toBe(true);
    expect(res.result.content[0].text).toMatch(/not in the workspace/);
  });

  it("answers unknown methods with method-not-found", () => {
    const res = handleRpc(door, { jsonrpc: "2.0", id: 5, method: "resources/list" }, "1.0") as any;
    expect(res.error.code).toBe(-32601);
  });
});

describe("the command-line twin", () => {
  const door = fakeDoor({ "01 Originals/C01-R Reader Copy - The Bounty v9.5.txt": "text" });

  it("runs status, chapters and read", () => {
    expect(JSON.parse(runCli(door, ["--json", "status"]).output).chapters).toBe(2);
    expect(JSON.parse(runCli(door, ["chapters"]).output)).toHaveLength(2);
    expect(JSON.parse(runCli(door, ["read", "1"]).output).text).toBe("text");
  });

  it("exits non-zero with a reason", () => {
    expect(runCli(door, ["read", "9"])).toMatchObject({ code: 1 });
    expect(runCli(door, ["dance"]).code).toBe(2);
  });
});
