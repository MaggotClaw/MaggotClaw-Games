// The AI door's plain pages and read-only keys (AI door, 2026-12-06), over real HTTP.
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AI_READS_PER_HOUR, createWebServer } from "../web/server.ts";

const PROSE = "The rain came down on Blackwood like it meant it. Silas Crane did not look up. ".repeat(12);
const BUNDLE = {
  manifest: { files: [
    { dropboxPath: "local:a", localRelativePath: "Chapter 01/C01-R Reader Copy - The Bounty v9.6.txt", revisionId: null, byteCount: 1, status: "downloaded" },
    { dropboxPath: "local:c", localRelativePath: "Chapter 01/C01-D Chapter Draft - The Bounty v3.0.txt", revisionId: null, byteCount: 1, status: "downloaded" },
    { dropboxPath: "local:b", localRelativePath: "Codex/01 Codex, ID Registry v1.49.txt", revisionId: null, byteCount: 1, status: "downloaded" }
  ] },
  files: {
    "01 Originals/Chapter 01/C01-R Reader Copy - The Bounty v9.6.txt": PROSE,
    "01 Originals/Chapter 01/C01-D Chapter Draft - The Bounty v3.0.txt": "DRAFT ONLY " + PROSE,
    "01 Originals/Codex/01 Codex, ID Registry v1.49.txt": "DC — Direct Carriers\nDC-001 — Silas Crane\n"
  }
};

async function start() {
  const dataDir = mkdtempSync(join(tmpdir(), "instar-aidoor-test-"));
  const web = createWebServer({
    dataDir, publicDir: join(__dirname, "..", "web", "public"), publicUrl: "http://127.0.0.1", project: "The Long Rot", version: "test",
    mcg: { secret: "", hubPublic: "https://account.example", hubBack: "http://127.0.0.1:1", enabled: false }, log: () => {}
  });
  const base = await new Promise<string>((done) => web.server.listen(0, "127.0.0.1", () => done(`http://127.0.0.1:${(web.server.address() as AddressInfo).port}`)));
  const sync = web.createToken("test", "sync", "sync");
  const up = await fetch(`${base}/api/sync`, { method: "POST", headers: { authorization: `Bearer ${sync.token}`, "content-type": "application/json" }, body: JSON.stringify(BUNDLE) });
  expect(up.status).toBe(200);
  const get = (path: string, key?: string) => fetch(base + path, { headers: key ? { authorization: `Bearer ${key}` } : {} });
  const mcp = (key: string, body: unknown) => fetch(`${base}/mcp`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(body) }).then((x) => x.json());
  return { web, base, get, mcp, stop: () => { web.close(); rmSync(dataDir, { recursive: true, force: true }); } };
}

describe("Web Instar AI door", () => {
  it("a reader-level read-only key reads finished chapters as Markdown and JSON, nothing more", async () => {
    const { web, base, get, mcp, stop } = await start();
    try {
      expect((await get("/ai/index.md")).status).toBe(401);
      const key = web.createToken("test", "Rosie", "ai-read", false, "reader");
      expect(key).toMatchObject({ kind: "ai-read", read: "reader", requests: false });

      const index = await get("/ai/index.md", key.token);
      expect(index.status).toBe(200);
      expect(index.headers.get("content-type")).toMatch(/^text\/markdown/);
      const text = await index.text();
      expect(text).toContain("01 The Bounty");
      expect(text).toContain("/ai/chapters/01.md");
      expect(text).toContain("read only, reader level");
      expect(text).not.toContain("Codex");

      const json = await (await get("/ai/index.json", key.token)).json();
      expect(json.chapters[0]).toMatchObject({ chapter: 1, title: "The Bounty", ready: true });
      expect(json.chapters[0].draft).toBeUndefined();

      const ch = await (await get("/ai/chapters/01.md", key.token)).text();
      expect(ch.startsWith("# Chapter 1 // The Bounty\n")).toBe(true);
      expect(ch).toContain("Silas Crane did not look up.");
      expect(ch).not.toContain("DRAFT ONLY");
      expect((await (await get("/ai/chapters/1.json", key.token)).json()).text).toContain("Silas");

      expect((await get("/ai/chapters/01.md?part=draft", key.token)).status).toBe(403);
      expect((await get("/ai/codex.md", key.token)).status).toBe(403);
      expect((await get("/ai/nothing", key.token)).status).toBe(404);
      expect((await fetch(`${base}/ai/index.md`, { method: "POST", headers: { authorization: `Bearer ${key.token}` } })).status).toBe(405);

      // MCP with the same key: only the read tools, writing refused.
      const tools = (await mcp(key.token, { jsonrpc: "2.0", id: 1, method: "tools/list" })).result.tools.map((t: { name: string }) => t.name);
      expect(tools).toContain("read_chapter");
      expect(tools).not.toContain("propose_change");
      expect(tools).not.toContain("checkout_chapter");
      expect(tools).not.toContain("list_comments");
      const out = await mcp(key.token, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "checkout_chapter", arguments: { chapter: 1 } } });
      expect(out.result.isError).toBe(true);
      expect(out.result.content[0].text).toMatch(/read only/);
      expect(web.store.load().locks).toEqual([]);

      // Reads are logged with who and what, never the text.
      const log = web.store.load().log.filter((l) => l.action === "read");
      expect(log.map((l) => l.detail)).toEqual(["Chapter 1 reader"]);
      expect(log[0].who).toBe("AI: Rosie");
      expect(JSON.stringify(web.store.load().log)).not.toContain("Silas Crane did not");

      // Revoked: shut.
      web.instar.mutate((s) => { s.tokens.find((t) => t.id === key.id)!.revoked = true; });
      expect((await get("/ai/index.md", key.token)).status).toBe(401);
    } finally { stop(); }
  });

  it("an editor-level read-only key also reads drafts and the Codex, and still cannot write", async () => {
    const { web, get, mcp, stop } = await start();
    try {
      const key = web.createToken("test", "Rosie", "ai-read", false, "editor");
      expect((await (await get("/ai/chapters/01.md?part=draft", key.token)).text())).toContain("DRAFT ONLY");
      const codex = await (await get("/ai/codex.md", key.token)).text();
      expect(codex).toContain("/ai/codex/01-id-registry.md");
      expect(await (await get("/ai/codex/01-id-registry.md", key.token)).text()).toContain("DC-001");
      const out = await mcp(key.token, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "propose_change", arguments: { chapter: 1, text: "x" } } });
      expect(out.result.isError).toBe(true);
      expect(web.store.load().proposals).toEqual([]);
    } finally { stop(); }
  });

  it("refuses a read-only key that would handle access requests, and counts reads per key per hour", async () => {
    const { web, get, stop } = await start();
    try {
      expect(() => web.createToken("test", "x", "ai-read", true)).toThrow(/full ai token/);
      expect(() => web.createToken("test", "x", "ai-read", false, "owner")).toThrow(/reader or editor/);
      const key = web.createToken("test", "Busy", "ai-read");
      expect(key.read).toBe("reader");
      for (let i = 0; i < AI_READS_PER_HOUR; i++) expect((await get("/ai/index.json", key.token)).status).toBe(200);
      expect((await get("/ai/index.json", key.token)).status).toBe(429);
      const other = web.createToken("test", "Calm", "ai-read");
      expect((await get("/ai/index.json", other.token)).status).toBe(200);
    } finally { stop(); }
  });

  it("never limits a full key on /mcp, counts only a read-only key's tool calls, and logs each read once an hour", async () => {
    const { web, get, mcp, stop } = await start();
    try {
      const full = web.createToken("test", "Claude", "ai");
      for (let i = 0; i < AI_READS_PER_HOUR + 5; i++) expect((await mcp(full.token, { jsonrpc: "2.0", id: i, method: "tools/list" })).result).toBeDefined();
      const ro = web.createToken("test", "Rosie", "ai-read");
      for (let i = 0; i < AI_READS_PER_HOUR + 5; i++) expect((await mcp(ro.token, { jsonrpc: "2.0", id: i, method: "ping" })).result).toBeDefined();
      const call = { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "read_chapter", arguments: { chapter: 1 } } };
      expect((await mcp(ro.token, call)).result.isError).toBeUndefined();
      expect((await get("/ai/chapters/01.md", ro.token)).status).toBe(200);
      expect(web.store.load().log.filter((l) => l.action === "read").map((l) => l.detail)).toEqual(["Chapter 1 reader"]);
      expect((await get("/ai/chapters/01.md?part=segment&segment=abc", ro.token)).status).toBe(400);
    } finally { stop(); }
  });

  it("logs a read-only key's tool read only when it worked, from what was read, never from junk arguments", async () => {
    const { web, mcp, stop } = await start();
    try {
      const ro = web.createToken("test", "Rosie", "ai-read");
      const call = (name: string, args: Record<string, unknown>, id: number) => mcp(ro.token, { jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
      for (let i = 0; i < 5; i++) expect((await call("read_chapter", { chapter: `1x${i}` }, i)).result.isError).toBe(true);
      expect((await call("read_chapter", { chapter: 1, part: "draft" }, 7)).result.isError).toBe(true);
      expect((await call("read_codex", { key: "x".repeat(5000) }, 8)).result.isError).toBe(true);
      expect(web.store.load().log.filter((l) => l.action === "read")).toEqual([]);
      expect((await call("read_chapter", { chapter: "1" }, 9)).result.isError).toBeUndefined();
      expect(web.store.load().log.filter((l) => l.action === "read").map((l) => l.detail)).toEqual(["Chapter 1 reader"]);
    } finally { stop(); }
  });

  it("tells an AI plainly whether it sent no key or a wrong or revoked one", async () => {
    const { web, get, stop } = await start();
    try {
      expect((await (await get("/ai/index.md")).json()).error).toMatch(/key is required/);
      expect((await (await get("/ai/index.md", "instar_wrong_0000000000000000000000")).json()).error).toMatch(/not known, or it was revoked/);
      const k = web.createToken("test", "Gone", "ai-read");
      web.store.save({ ...web.store.load(), tokens: web.store.load().tokens.map((t) => t.id === k.id ? { ...t, revoked: true } : t) });
      const r = await get("/ai/index.md", k.token);
      expect(r.status).toBe(401);
      expect((await r.json()).error).toMatch(/not known, or it was revoked/);
    } finally { stop(); }
  });

  it("a full ai key still works on /mcp and can read /ai too", async () => {
    const { web, get, mcp, stop } = await start();
    try {
      const key = web.createToken("test", "Claude", "ai");
      expect(key.read).toBeNull();
      expect((await get("/ai/codex.md", key.token)).status).toBe(200);
      const out = await mcp(key.token, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "checkout_chapter", arguments: { chapter: 1 } } });
      expect(out.result.isError).toBeUndefined();
    } finally { stop(); }
  });
});
