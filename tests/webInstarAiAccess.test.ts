// Give your AI access (2026-12-06): a one-time pairing code from Settings, traded once for the AI's own sign-in,
// full access by default, read only as a second choice. Over real HTTP with real sign-ins.
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createWebServer } from "../web/server.ts";

const PROSE = "The rain came down on Blackwood like it meant it. Silas Crane did not look up. ".repeat(12);
const BUNDLE = {
  manifest: { files: [
    { dropboxPath: "local:a", localRelativePath: "Chapter 01/C01-R Reader Copy - The Bounty v9.6.txt", revisionId: null, byteCount: 1, status: "downloaded" },
    { dropboxPath: "local:b", localRelativePath: "Codex/01 Codex, ID Registry v1.49.txt", revisionId: null, byteCount: 1, status: "downloaded" }
  ] },
  files: {
    "01 Originals/Chapter 01/C01-R Reader Copy - The Bounty v9.6.txt": PROSE,
    "01 Originals/Codex/01 Codex, ID Registry v1.49.txt": "DC — Direct Carriers\nDC-001 — Silas Crane\n"
  }
};

async function start() {
  const dataDir = mkdtempSync(join(tmpdir(), "instar-aiaccess-test-"));
  const web = createWebServer({
    dataDir, publicDir: join(__dirname, "..", "web", "public"), publicUrl: "http://127.0.0.1", project: "The Long Rot", version: "test",
    mcg: { secret: "", hubPublic: "https://account.example", hubBack: "http://127.0.0.1:1", enabled: false }, log: () => {}
  });
  const base = await new Promise<string>((done) => web.server.listen(0, "127.0.0.1", () => done(`http://127.0.0.1:${(web.server.address() as AddressInfo).port}`)));
  const sync = web.createToken("test", "sync", "sync");
  expect((await fetch(`${base}/api/sync`, { method: "POST", headers: { authorization: `Bearer ${sync.token}`, "content-type": "application/json" }, body: JSON.stringify(BUNDLE) })).status).toBe(200);

  // A person signed in through an invitation link (MaggotClaw off, as on a PC).
  async function person(name: string, role: "owner" | "editor" | "reader") {
    const inv = web.createInvite("command line", name, role, 7);
    const code = inv.link.split("#")[1];
    const r = await fetch(`${base}/api/invite/accept`, { method: "POST", headers: { "content-type": "application/json", origin: base, "sec-fetch-site": "same-origin" }, body: JSON.stringify({ code }) });
    expect(r.status).toBe(200);
    const cookie = r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    const id = (await (await fetch(`${base}/api/me`, { headers: { cookie } })).json()).person.id as string;
    const post = (path: string, body: unknown = {}) => fetch(base + path, { method: "POST", headers: { cookie, "content-type": "application/json", origin: base, "sec-fetch-site": "same-origin" }, body: JSON.stringify(body) });
    const get = (path: string) => fetch(base + path, { headers: { cookie } });
    const code_ = async (body: Record<string, unknown> = {}) => {
      const res = await post("/api/ai-access/codes", body);
      expect(res.status).toBe(200);
      return res.json() as Promise<{ id: string; code: string; level: string; days: number | null; expiresAt: number }>;
    };
    return { id, post, get, makeCode: code_ };
  }

  const pair = (code: string, name = "Claude on MCG") => fetch(`${base}/ai/pair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code, name }) });
  let rpcId = 1;
  const mcp = (key: string, method: string, params: Record<string, unknown> = {}) =>
    fetch(`${base}/mcp`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: rpcId++, method, params }) });
  const tool = async (key: string, name: string, args: Record<string, unknown> = {}) => {
    const r = await (await mcp(key, "tools/call", { name, arguments: args })).json();
    return { error: r.result.isError === true, text: String(r.result.content[0].text) };
  };
  const call = (key: string, toolName: string, args: Record<string, unknown> = {}) =>
    fetch(`${base}/ai/call`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify({ tool: toolName, arguments: args }) });
  const age = (fn: (s: ReturnType<typeof web.store.load>) => void) => { const s = web.store.load(); fn(s); web.store.save(s); };
  return { web, base, person, pair, mcp, tool, call, age, stop: () => { web.close(); rmSync(dataDir, { recursive: true, force: true }); } };
}

async function trade(t: Awaited<ReturnType<typeof start>>, code: string, name?: string) {
  const r = await t.pair(code, name);
  expect(r.status).toBe(200);
  return (await r.json()) as { key: string; level: string; role: string; expiresAt: string | null; how: string };
}

describe("Give your AI access", () => {
  it("a code made in Settings is full access by default, works once, and gives the AI its own lasting sign-in", async () => {
    const t = await start();
    try {
      const owner = await t.person("Maggot", "owner");
      const made = await owner.makeCode({ label: "My Claude" });
      expect(made.code.startsWith("instar_pair_")).toBe(true);
      expect(made.code.length).toBeGreaterThan(40);
      expect(made.level).toBe("full");
      // the code itself is kept only as a hash
      expect(JSON.stringify(t.web.store.load())).not.toContain(made.code);

      // a pairing code is not a key
      expect((await (await t.mcp(made.code, "initialize")).json()).error).toMatch(/one-time pairing code/);

      const got = await trade(t, made.code);
      expect(got).toMatchObject({ level: "full", role: "owner", expiresAt: null });
      expect(got.key.startsWith("instar_ai_")).toBe(true);
      expect(got.how).toContain("/mcp");
      expect(JSON.stringify(t.web.store.load())).not.toContain(got.key);

      // used: a code works once
      const again = await t.pair(made.code);
      expect(again.status).toBe(410);
      expect((await again.json()).error).toMatch(/already used/);

      // the AI sees everything its person may do, and says who it is
      const status = JSON.parse((await t.tool(got.key, "status")).text);
      expect(status.you).toMatchObject({ name: "AI: Claude on MCG", role: "owner", kind: "ai" });
      expect(status.access).toBe("full access, owner level");
      const list = await (await t.mcp(got.key, "tools/list")).json();
      const names = list.result.tools.map((x: { name: string }) => x.name);
      for (const n of ["read_chapter", "propose_change", "add_comment", "decide_change", "invite_person", "change_person", "read_log", "list_access_requests"]) expect(names).toContain(n);

      // and it shows in Settings by name, with level and state
      const view = await (await owner.get("/api/ai-access")).json();
      expect(view.signins[0]).toMatchObject({ name: "Claude on MCG", label: "My Claude", level: "full", role: "owner", for: "Maggot", state: "working" });
      expect(view.codes).toHaveLength(0);
    } finally { t.stop(); }
  });

  it("refuses wrong, expired and cancelled codes with plain words, and slows down guessing", async () => {
    const t = await start();
    try {
      const owner = await t.person("Maggot", "owner");
      const wrong = await t.pair("instar_pair_nothing_like_a_real_code_00000000000");
      expect(wrong.status).toBe(404);
      expect((await wrong.json()).error).toMatch(/not known/);

      const old = await owner.makeCode();
      t.age((s) => { s.pairings.find((p) => p.id === old.id)!.expiresAt = Date.now() - 1; });
      const ran = await t.pair(old.code);
      expect(ran.status).toBe(410);
      expect((await ran.json()).error).toMatch(/ran out/);

      const gone = await owner.makeCode();
      expect((await owner.post(`/api/ai-access/codes/${gone.id}/cancel`)).status).toBe(200);
      expect((await (await t.pair(gone.code)).json()).error).toMatch(/cancelled/);

      // ten misses from one place, then a wait
      for (let i = 0; i < 10; i++) await t.pair(`instar_pair_guess_${i}`);
      const blocked = await t.pair("instar_pair_guess_more");
      expect(blocked.status).toBe(429);
    } finally { t.stop(); }
  });

  it("read only can read and change nothing", async () => {
    const t = await start();
    try {
      const owner = await t.person("Maggot", "owner");
      const got = await trade(t, (await owner.makeCode({ level: "read" })).code, "Rosie");
      expect(got.level).toBe("read");
      expect((await t.tool(got.key, "read_chapter", { chapter: 1 })).text).toContain("Silas Crane");
      for (const [name, args] of [["add_comment", { chapter: 1, text: "hi" }], ["checkout_chapter", { chapter: 1 }], ["decide_change", { id: "x", decision: "approved" }], ["invite_person", { name: "X", role: "reader" }]] as const) {
        const r = await t.tool(got.key, name, args);
        expect(r.error).toBe(true);
        expect(r.text).toMatch(/read only/);
      }
      expect((await t.call(got.key, "add_comment", { chapter: 1, text: "hi" })).status).toBe(400);
      expect(t.web.store.load().comments).toHaveLength(0);
    } finally { t.stop(); }
  });

  it("full access never goes past its person: an editor's AI cannot approve or manage people, a reader's AI only reads and comments", async () => {
    const t = await start();
    try {
      await t.person("Maggot", "owner");
      const editor = await t.person("Ed", "editor");
      const reader = await t.person("Rea", "reader");
      const ed = await trade(t, (await editor.makeCode()).code, "Ed's AI");
      const re = await trade(t, (await reader.makeCode()).code, "Rea's AI");
      expect(ed.role).toBe("editor");

      // the editor's AI can check out and propose, not approve
      expect((await t.tool(ed.key, "checkout_chapter", { chapter: 1 })).error).toBe(false);
      const prop = JSON.parse((await t.tool(ed.key, "propose_change", { chapter: 1, text: "New text.", note: "tighter" })).text);
      const decide = await t.tool(ed.key, "decide_change", { id: prop.id, decision: "approved" });
      expect(decide.error).toBe(true);
      expect(decide.text).toMatch(/not open to this sign-in \(editor level\)/);
      expect((await t.tool(ed.key, "invite_person", { name: "X", role: "reader" })).error).toBe(true);

      // the reader's AI comments, and cannot reach the Codex or check out
      expect((await t.tool(re.key, "add_comment", { chapter: 1, text: "Loved it." })).error).toBe(false);
      expect((await t.tool(re.key, "read_codex", { key: "01-id-registry" })).error).toBe(true);
      expect((await t.tool(re.key, "checkout_chapter", { chapter: 1 })).error).toBe(true);
      const tools = (await (await t.mcp(re.key, "tools/list")).json()).result.tools.map((x: { name: string }) => x.name);
      expect(tools).not.toContain("read_codex");

      // each person sees only their own AIs in Settings
      const edView = await (await editor.get("/api/ai-access")).json();
      expect(edView.signins.map((x: { name: string }) => x.name)).toEqual(["Ed's AI"]);
      const notMine = (await (await reader.get("/api/ai-access")).json()).signins;
      expect(notMine.map((x: { name: string }) => x.name)).toEqual(["Rea's AI"]);
      const edId = edView.signins[0].id;
      expect((await reader.post(`/api/ai-access/${edId}/switch-off`)).status).toBe(404);

      // if the editor is made a reader, their AI is a reader too
      t.age((s) => { s.people.find((p) => p.name === "Ed")!.role = "reader"; });
      expect((await t.tool(ed.key, "checkout_chapter", { chapter: 1 })).error).toBe(true);
    } finally { t.stop(); }
  });

  it("the author's AI does the author's work, is logged by name, and cannot touch owners", async () => {
    const t = await start();
    try {
      const owner = await t.person("Maggot", "owner");
      const editor = await t.person("Ed", "editor");
      const ai = await trade(t, (await owner.makeCode()).code);

      // plain HTTP for an AI with no MCP client
      const st = await t.call(ai.key, "status");
      expect(st.status).toBe(200);
      expect((await st.json()).result.you.role).toBe("owner");

      // a whole change, start to end, by the AI
      expect((await t.tool(ai.key, "checkout_chapter", { chapter: 1 })).error).toBe(false);
      const prop = JSON.parse((await t.tool(ai.key, "propose_change", { chapter: 1, text: "Better text.", note: "fix" })).text);
      expect(JSON.parse((await t.tool(ai.key, "decide_change", { id: prop.id, decision: "approved" })).text).status).toBe("approved");
      expect((await t.tool(ai.key, "checkin_chapter", { chapter: 1 })).error).toBe(false);

      // people: invite and change readers and editors, never owners
      const inv = JSON.parse((await t.tool(ai.key, "invite_person", { name: "New One", role: "reader" })).text);
      expect(inv.link).toContain("/invite#");
      const own = await t.tool(ai.key, "invite_person", { name: "Boss", role: "owner" });
      expect(own.error).toBe(true);
      const people = JSON.parse((await t.tool(ai.key, "list_people")).text).people as Array<{ id: string; name: string }>;
      const ownerRow = people.find((p) => p.name === "Maggot")!;
      expect((await t.tool(ai.key, "change_person", { id: ownerRow.id, remove: true })).text).toMatch(/cannot change or remove an owner/);
      expect((await t.tool(ai.key, "change_person", { id: editor.id, role: "reader" })).error).toBe(false);

      // the AI's own log, with what, where and which sign-in
      const signin = (await (await owner.get("/api/ai-access")).json()).signins[0];
      const log = await (await owner.get(`/api/ai-access/${signin.id}/log`)).json() as Array<{ action: string; detail: string; who: string; actorId: string }>;
      const actions = log.map((e) => e.action);
      for (const a of ["checked out", "proposed a change", "approved a change", "checked in", "invited", "changed access", "signed in for the first time"]) expect(actions).toContain(a);
      expect(log.every((e) => e.actorId === `ai:${signin.id}`)).toBe(true);
      expect(log.find((e) => e.action === "changed access")!.detail).toBe("Ed is now reader (was editor)");
      // the book itself was never written: the change waits as its own file for the author's PC
      expect(t.web.store.readBook("01 Originals/Chapter 01/C01-R Reader Copy - The Bounty v9.6.txt")).toBe(PROSE);
    } finally { t.stop(); }
  });

  it("a paired sign-in's log never shows old unmarked lines of another key with the same name", async () => {
    const t = await start();
    try {
      await t.person("Maggot", "owner");
      const reader = await t.person("Rea", "reader");
      // an old line from the author's People-page key, written before log lines carried actorId
      t.age((s) => { s.log.push({ at: Date.now() - 1000, who: "AI: Claude", kind: "ai", action: "read", detail: "Chapter 2 draft (secret)" }); });
      await trade(t, (await reader.makeCode()).code, "Claude");
      const signin = (await (await reader.get("/api/ai-access")).json()).signins[0];
      const log = await (await reader.get(`/api/ai-access/${signin.id}/log`)).json() as Array<{ detail: string }>;
      expect(log.some((e) => e.detail.includes("secret"))).toBe(false);
      expect(log.length).toBeGreaterThan(0);
    } finally { t.stop(); }
  });

  it("switching off, an end date, and removing the person all stop the AI at once; new code makes a fresh one", async () => {
    const t = await start();
    try {
      const owner = await t.person("Maggot", "owner");
      const editor = await t.person("Ed", "editor");

      const a = await trade(t, (await owner.makeCode({ days: 7 })).code, "Week AI");
      expect(a.expiresAt).not.toBeNull();
      const view = (await (await owner.get("/api/ai-access")).json()).signins as Array<{ id: string; name: string }>;
      const weekId = view.find((x) => x.name === "Week AI")!.id;
      t.age((s) => { s.tokens.find((x) => x.id === weekId)!.expiresAt = Date.now() - 1; });
      const ended = await t.mcp(a.key, "tools/list");
      expect(ended.status).toBe(401);
      expect((await ended.json()).error).toMatch(/"Week AI" ended on/);

      const b = await trade(t, (await owner.makeCode()).code, "Off AI");
      const offId = ((await (await owner.get("/api/ai-access")).json()).signins as Array<{ id: string; name: string }>).find((x) => x.name === "Off AI")!.id;
      expect((await t.tool(b.key, "status")).error).toBe(false);
      const fresh = await (await owner.post(`/api/ai-access/${offId}/new-code`)).json();
      expect(fresh.code.startsWith("instar_pair_")).toBe(true);
      expect(fresh.level).toBe("full");
      const off = await t.call(b.key, "status");
      expect(off.status).toBe(401);
      expect((await off.json()).error).toMatch(/"Off AI" was switched off/);
      const c = await trade(t, fresh.code, "Off AI");
      expect((await t.tool(c.key, "status")).error).toBe(false);

      const e = await trade(t, (await editor.makeCode()).code, "Ed's AI");
      t.age((s) => { s.people.find((p) => p.name === "Ed")!.removed = true; });
      const gone = await t.mcp(e.key, "tools/list");
      expect(gone.status).toBe(401);
      expect((await gone.json()).error).toMatch(/no longer on Instar's list/);
    } finally { t.stop(); }
  });

  it("new code keeps the old sign-in when the code is refused, and an older key comes back read only", async () => {
    const t = await start();
    try {
      const owner = await t.person("Maggot", "owner");
      const ai = await trade(t, (await owner.makeCode({ label: "Kept" })).code);
      for (let i = 0; i < 10; i++) await owner.makeCode({ label: `open ${i}` });
      const id = t.web.store.load().tokens.find((x) => x.name === "Claude on MCG")!.id;
      const refused = await owner.post(`/api/ai-access/${id}/new-code`);
      expect(refused.status).toBe(429);
      expect((await t.tool(ai.key, "status")).error).toBe(false);   // still working
      const old = t.web.createToken("test", "Old full key", "ai");
      const oldId = t.web.store.load().tokens.find((x) => x.name === "Old full key")!.id;
      for (const c of (await (await owner.get("/api/ai-access")).json()).codes) await owner.post(`/api/ai-access/codes/${c.id}/cancel`);
      const fresh = await (await owner.post(`/api/ai-access/${oldId}/new-code`)).json();
      expect(fresh.level).toBe("read");
      expect((await fetch(`${t.base}/ai/index.md`, { headers: { authorization: `Bearer ${old.token}` } })).status).toBe(401);
    } finally { t.stop(); }
  });

  it("only offers the end dates and levels it knows", async () => {
    const t = await start();
    try {
      const owner = await t.person("Maggot", "owner");
      expect((await owner.post("/api/ai-access/codes", { level: "admin" })).status).toBe(400);
      expect((await owner.post("/api/ai-access/codes", { days: 3 })).status).toBe(400);
      expect((await owner.makeCode({ days: 30, level: "read" }))).toMatchObject({ days: 30, level: "read" });
      const help = await fetch(`${t.base}/ai/pair`);
      expect(await help.text()).toContain("POST http://127.0.0.1/ai/pair");
      for (const body of ["null", "5", "\"x\"", "[]", "not json"]) {
        const r = await fetch(`${t.base}/ai/pair`, { method: "POST", headers: { "content-type": "application/json" }, body });
        expect(r.status).toBe(400);
        expect((await r.json()).error).toMatch(/^Send JSON/);
      }
    } finally { t.stop(); }
  });
});
