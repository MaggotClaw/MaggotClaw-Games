import { describe, expect, it } from "vitest";
import {
  callWebTool, checkBundle, codexIndex, createInstar, emptyState, handleWebRpc, isSyncable, normalizeState, stripContextWrapper,
  type Actor, type State
} from "../web/core.ts";
import type { ProjectDocument } from "../src/projectDocs";

const doc = (name: string, status = "downloaded"): ProjectDocument => ({ dropboxPath: `local:${name}`, localRelativePath: name, revisionId: null, byteCount: 1, status });

const PROSE = "The rain came down on Blackwood like it meant it. Silas Crane did not look up. ".repeat(12);
const FILES = [
  doc("Chapter 01/C01-R Reader Copy - The Bounty v9.6.txt"),
  doc("Chapter 01/C01-D Chapter Draft - The Bounty v1_8.txt"),
  doc("Chapter 01/C01-P02 Draft Segment - The Bounty v4_7.txt"),
  doc("Chapter 02/C02-R Reader Copy - The Blackwood v1.0.txt"),      // title only: not ready for readers
  doc("Chapter 02/C02-D Chapter Draft - The Blackwood v2.0.txt"),
  doc("Codex/01 Codex, ID Registry v1.49.txt"),
  doc("Codex/Dead File - 01 Codex, ID Registry v1_48.txt"),
  doc("Codex/11 Codex, Locations v1.7.txt"),
  doc("Codex/11 Codex, Locations v1_9.txt"),
  doc("Codex/31 Codex, Possible Spoilers & Events v1.9.txt"),
  doc("People/Reader List v1.0.txt")
];
const REGISTRY = "DC — Direct Carriers\nDC-001 — Silas Crane\nLO — Locations\nLO-001 — Blackwood\n";

function world(extra: Record<string, string> = {}) {
  const disk: Record<string, string> = {
    ".mcg-project/manifest.json": JSON.stringify({ files: FILES }),
    "01 Originals/Chapter 01/C01-R Reader Copy - The Bounty v9.6.txt": `C01 The Bounty\n\n${PROSE}`,
    "01 Originals/Chapter 01/C01-D Chapter Draft - The Bounty v1_8.txt": `Draft. ${PROSE}`,
    "01 Originals/Chapter 01/C01-P02 Draft Segment - The Bounty v4_7.txt": "Segment two.",
    "01 Originals/Chapter 02/C02-R Reader Copy - The Blackwood v1.0.txt": "C02 The Blackwood",
    "01 Originals/Chapter 02/C02-D Chapter Draft - The Blackwood v2.0.txt": "Draft of two.",
    "01 Originals/Codex/01 Codex, ID Registry v1.49.txt": REGISTRY,
    "01 Originals/Codex/11 Codex, Locations v1_9.txt": "Locations, newest.",
    "01 Originals/Codex/11 Codex, Locations v1.7.txt": "Locations, old.",
    ...extra
  };
  let state: State = emptyState();
  const proposals: Record<string, string> = {};
  let clock = Date.UTC(2026, 9, 20, 12, 0, 0);
  let n = 0;
  const instar = createInstar({
    project: "The Long Rot", programVersion: "1.28.4-beta",
    readBook: (rel) => disk[rel] ?? null,
    state: () => structuredClone(state),
    save: (s) => { state = structuredClone(s); },
    writeProposal: (rel, text) => { proposals[rel] = text; },
    readProposal: (rel) => proposals[rel] ?? null,
    now: () => (clock += 1000),
    newId: () => `id${++n}`
  });
  return { instar, get state() { return state; }, proposals };
}

const owner: Actor = { id: "p1", name: "Maggot", role: "owner", kind: "person" };
const editor: Actor = { id: "p2", name: "Quinn", role: "editor", kind: "person" };
const reader: Actor = { id: "p3", name: "Vina", role: "reader", kind: "person" };
const ai: Actor = { id: "ai:t1", name: "AI: Claude", role: "editor", kind: "ai" };

describe("the Codex index", () => {
  const index = codexIndex(FILES);
  it("keeps the newest version of each document and leaves dead files and non-Codex files out", () => {
    expect(index.map((e) => e.key)).toEqual(["01-id-registry", "11-locations", "31-possible-spoilers-events"]);
    expect(index.find((e) => e.key === "11-locations")?.version).toBe("1.9");
    expect(index.find((e) => e.key === "01-id-registry")?.file).toBe("Codex/01 Codex, ID Registry v1.49.txt");
  });
});

describe("who sees what", () => {
  it("readers can open only chapters with a real Reader Copy (others listed as not ready), and no drafts", () => {
    const { instar } = world();
    expect(instar.chapters("reader").map((c) => [c.chapter, c.ready])).toEqual([[1, true], [2, false]]);
    expect(instar.chapters("reader")[1].reader).toBeNull();
    expect(instar.chapters("reader")[0].draft).toBeNull();
    expect(() => instar.readChapter("reader", { chapter: 1, part: "draft" })).toThrow(/Reader Copy only/);
    expect(() => instar.readChapter("reader", { chapter: 2 })).toThrow(/not ready/);
    expect(instar.readChapter("reader", { chapter: 1 }).text).toContain("Silas Crane");
  });
  it("editors get every chapter, drafts, segments and the Codex; readers do not get the Codex", () => {
    const { instar } = world();
    expect(instar.chapters("editor").map((c) => c.chapter)).toEqual([1, 2]);
    expect(instar.readChapter("editor", { chapter: 1, part: "segment", segment: 2 }).text).toBe("Segment two.");
    expect(instar.readCodex("editor", "11-locations").text).toBe("Locations, newest.");
    expect(() => instar.codex("reader")).toThrow(/author and editors/);
  });
  it("finds canon names with the program's own Story Brain", () => {
    const { instar } = world();
    expect(instar.canonIn("editor", "Silas Crane walked into Blackwood.").map((e) => e.id)).toEqual(["DC-001", "LO-001"]);
    expect(instar.registrySearch("editor", "silas").map((e) => e.id)).toEqual(["DC-001"]);
  });
  it("says plainly when the book has not been sent up", () => {
    const { instar } = world({ ".mcg-project/manifest.json": undefined as unknown as string });
    expect(() => instar.chapters("owner")).toThrow(/web:sync/);
    expect(instar.status(owner).bookOnServer).toBe(false);
  });
});

describe("Word text copies", () => {
  it("lose the program's file-name heading and source comment", () => {
    const md = "﻿# C01-R Reader Copy - The Bounty v9.7\n\n<!-- Source: local:Chapter 01/x.docx | Extracted from a Word document -->\n\nChapter One\n\n# Not a wrapper";
    expect(stripContextWrapper(md)).toBe("Chapter One\n\n# Not a wrapper");
    expect(stripContextWrapper("Plain text")).toBe("Plain text");
  });
});

describe("check-out: one holder per chapter", () => {
  it("lets one person hold a chapter and refuses everyone else", () => {
    const w = world();
    expect(w.instar.checkout(editor, 1)).toMatchObject({ chapter: 1, holder: "Quinn", already: false });
    expect(w.instar.checkout(editor, 1).already).toBe(true);
    expect(() => w.instar.checkout(ai, 1)).toThrow(/checked out by Quinn/);
    expect(() => w.instar.checkout(reader, 1)).toThrow(/Only the author and editors/);
    expect(() => w.instar.checkout(editor, 9)).toThrow(/no chapter 9/);
    expect(w.instar.chapters("editor")[0].lockedBy).toBe("Quinn");
    expect(w.instar.whoHas(1)).toHaveLength(1);
  });
  it("only the holder hands it back, or the owner with force", () => {
    const w = world();
    w.instar.checkout(editor, 1);
    expect(() => w.instar.checkin(ai, 1)).toThrow(/only they/);
    expect(() => w.instar.checkin(owner, 1)).toThrow(/with force/);
    expect(w.instar.checkin(owner, 1, true)).toMatchObject({ released: true, holder: "Quinn" });
    expect(w.state.log.map((l) => l.action)).toEqual(["checked out", "took back"]);
  });
});

describe("proposed changes never touch the book", () => {
  it("needs the chapter checked out, writes to Proposed Changes, and only the owner decides", () => {
    const w = world();
    expect(() => w.instar.propose(editor, { chapter: 1, text: "New" })).toThrow(/Check chapter 1 out first/);
    w.instar.checkout(editor, 1);
    expect(() => w.instar.propose(ai, { chapter: 1, text: "New" })).toThrow(/checked out by Quinn, not you/);
    const p = w.instar.propose(editor, { chapter: 1, part: "draft", text: "A better draft.", note: "tighter opening" });
    expect(p).toMatchObject({ chapter: 1, part: "draft", baseVersion: "1.8", status: "waiting", byName: "Quinn" });
    expect(p.file).toMatch(/^C01\/\d{8}-\d{6} id\d+ - C01-D Chapter Draft - The Bounty v1_8\.txt$/);
    expect(w.proposals[p.file]).toBe("A better draft.");
    expect(() => w.instar.decide(editor, p.id, "approved")).toThrow(/Only the author/);
    expect(w.instar.decide(owner, p.id, "approved", "yes").status).toBe("approved");
    expect(() => w.instar.decide(owner, p.id, "rejected")).toThrow(/already approved/);
    expect(() => w.instar.decide(owner, p.id, "maybe")).toThrow(/approve or turn_down/);
    expect(w.instar.proposalText(owner, p.id).baseText).toContain("Draft.");
    expect(w.instar.proposals(editor)).toHaveLength(1);
    expect(w.instar.proposals(reader)).toHaveLength(0);
    w.instar.checkout(editor, 2);
    const q = w.instar.propose(editor, { chapter: 2, text: "Other." });
    expect(w.instar.decide(owner, q.id, "turn_down", "no").status).toBe("rejected");
  });
  it("refuses empty and oversized text", () => {
    const w = world();
    w.instar.checkout(owner, 1);
    expect(() => w.instar.propose(owner, { chapter: 1, text: "  " })).toThrow(/empty/);
    expect(() => w.instar.propose(owner, { chapter: 1, text: "x".repeat(400_001) })).toThrow(/longer than/);
  });
});

describe("comments", () => {
  it("readers see their own; editors see all and answer", () => {
    const w = world();
    const c = w.instar.addComment(reader, { chapter: 1, sentence: 3, anchor: "Silas Crane did not look up.", text: "Loved this line." });
    w.instar.addComment(editor, { chapter: 1, text: "Pacing note." });
    expect(w.instar.comments(reader, 1).map((x) => x.text)).toEqual(["Loved this line."]);
    expect(w.instar.comments(editor, 1)).toHaveLength(2);
    expect(() => w.instar.answerComment(reader, c.id, { answer: "x" })).toThrow(/answer comments/);
    w.instar.answerComment(owner, c.id, { answer: "Thank you!" });
    expect(w.instar.comments(reader, 1)[0]).toMatchObject({ answer: "Thank you!", answeredBy: "Maggot", sentence: 3 });
    expect(() => w.instar.addComment(reader, { chapter: 2, text: "hi" })).toThrow(/no chapter 2/);
    expect(() => w.instar.addComment(reader, { chapter: 1, text: "   " })).toThrow(/Write something/);
  });
});

describe("the AI door over HTTPS", () => {
  it("speaks MCP and follows the same rules", () => {
    const w = world();
    const init = handleWebRpc(w.instar, ai, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } }, "1.28.4-beta") as { result: { serverInfo: { name: string } } };
    expect(init.result.serverInfo.name).toBe("instar-web");
    const list = handleWebRpc(w.instar, ai, { jsonrpc: "2.0", id: 2, method: "tools/list" }, "x") as { result: { tools: Array<{ name: string }> } };
    expect(list.result.tools.map((t) => t.name)).toContain("propose_change");
    expect(handleWebRpc(w.instar, ai, { jsonrpc: "2.0", method: "notifications/initialized" }, "x")).toBeNull();
    const refused = callWebTool(w.instar, ai, "propose_change", { chapter: 1, text: "AI text" });
    expect(refused.isError).toBe(true);
    expect(callWebTool(w.instar, ai, "checkout_chapter", { chapter: 1 }).isError).toBeUndefined();
    const ok = callWebTool(w.instar, ai, "propose_change", { chapter: 1, text: "AI text", note: "suggestion" });
    expect(JSON.parse(ok.content[0].text)).toMatchObject({ byKind: "ai", byName: "AI: Claude", status: "waiting" });
    expect(JSON.parse(callWebTool(w.instar, ai, "who_has", {}).content[0].text)[0]).toMatchObject({ chapter: 1, holder: "AI: Claude", kind: "ai" });
    expect(callWebTool(w.instar, ai, "nope", {}).isError).toBe(true);
  });
});

describe("what the PC may send up", () => {
  it("accepts chapter and Codex text only", () => {
    expect(isSyncable("01 Originals/Chapter 01/C01-R Reader Copy - The Bounty v9.6.txt")).toBe(true);
    expect(isSyncable("03 AI Context/Chapter 01/C01-R Reader Copy - The Bounty v9.7.docx.md")).toBe(true);
    expect(isSyncable("01 Originals/Codex/01 Codex, ID Registry v1.49.txt")).toBe(true);
    expect(isSyncable("01 Originals/Codex/Dead File - 01 Codex, ID Registry v1_48.txt")).toBe(false);
    expect(isSyncable("01 Originals/People/Reader List v1.0.txt")).toBe(false);
    expect(isSyncable("01 Originals/Chapter 01/C01-R Reader Copy - The Bounty v9.6.docx")).toBe(false);
    expect(isSyncable("01 Originals/../secret.txt")).toBe(false);
    expect(isSyncable(".mcg-project/manifest.json")).toBe(false);
    expect(isSyncable("03 AI Context/Old Manuscripts/00 Master Codex v2.7.docx.md")).toBe(false);
  });
  it("refuses a bundle with anything else in it, and trims the manifest to what was sent", () => {
    const good = { "01 Originals/Chapter 01/C01-R Reader Copy - The Bounty v9.6.txt": "text" };
    expect(() => checkBundle({ manifest: { files: FILES }, files: { ...good, "01 Originals/People/Reader List v1.0.txt": "names" } })).toThrow(/Refused/);
    const ok = checkBundle({ manifest: { files: FILES }, files: good });
    expect(ok.manifest.files).toEqual([FILES[0]]);
    expect(() => checkBundle({ files: good })).toThrow(/no manifest/);
  });
  it("normalizes a saved state", () => {
    expect(normalizeState({ people: [{ id: "x" }], junk: 1 }).people).toHaveLength(1);
    expect(normalizeState("nonsense").locks).toEqual([]);
  });
});
