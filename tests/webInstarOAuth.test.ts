// Sign in with Instar for AI apps (OAuth on /mcp, 2026-12-06): an app such as a claude.ai connector registers,
// the person presses Allow, and the app trades the code (PKCE S256) for its own sign-in. Over real HTTP.
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createWebServer, safeNext } from "../web/server.ts";
import { emptyState, liveLocks } from "../web/core.ts";

const CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const b64u = (b: Buffer) => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function start() {
  const dataDir = mkdtempSync(join(tmpdir(), "instar-oauth-test-"));
  const web = createWebServer({
    dataDir, publicDir: join(__dirname, "..", "web", "public"), publicUrl: "http://127.0.0.1", project: "The Long Rot", version: "test",
    mcg: { secret: "", hubPublic: "https://account.example", hubBack: "http://127.0.0.1:1", enabled: false }, log: () => {}
  });
  const base = await new Promise<string>((done) => web.server.listen(0, "127.0.0.1", () => done(`http://127.0.0.1:${(web.server.address() as AddressInfo).port}`)));
  async function person(name: string, role: "owner" | "editor" | "reader") {
    const code = web.createInvite("command line", name, role, 7).link.split("#")[1];
    const r = await fetch(`${base}/api/invite/accept`, { method: "POST", headers: { "content-type": "application/json", origin: base, "sec-fetch-site": "same-origin" }, body: JSON.stringify({ code }) });
    expect(r.status).toBe(200);
    const cookie = r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    return { cookie, get: (path: string) => fetch(base + path, { headers: { cookie }, redirect: "manual" }), post: (path: string, body: unknown = {}) => fetch(base + path, { method: "POST", headers: { cookie, "content-type": "application/json", origin: base, "sec-fetch-site": "same-origin" }, body: JSON.stringify(body) }) };
  }
  const register = (body: unknown) => fetch(`${base}/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const mcp = (key: string | null, method: string, params: Record<string, unknown> = {}) =>
    fetch(`${base}/mcp`, { method: "POST", headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const token = (form: Record<string, string>) => fetch(`${base}/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form).toString() });

  // The whole dance an app does: register, Allow (as `who`), trade the code.
  async function connect(who: Awaited<ReturnType<typeof person>>, level: "full" | "read" = "full", answer = "allow") {
    const reg = await (await register({ client_name: "Claude", redirect_uris: [CALLBACK] })).json() as { client_id: string };
    const verifier = b64u(randomBytes(32));
    const challenge = b64u(createHash("sha256").update(verifier).digest());
    const ask = { response_type: "code", client_id: reg.client_id, redirect_uri: CALLBACK, state: "st4te", code_challenge: challenge, code_challenge_method: "S256", resource: `http://127.0.0.1/mcp` };
    const page = await who.get(`/authorize?${new URLSearchParams(ask)}`);
    expect(page.status).toBe(200);
    const allow = await fetch(`${base}/authorize`, {
      method: "POST", redirect: "manual",
      headers: { cookie: who.cookie, "content-type": "application/x-www-form-urlencoded", origin: base, "sec-fetch-site": "same-origin" },
      body: new URLSearchParams({ client_id: reg.client_id, redirect_uri: CALLBACK, state: "st4te", code_challenge: challenge, resource: ask.resource, level, answer }).toString()
    });
    expect(allow.status).toBe(302);
    const back = new URL(allow.headers.get("location")!);
    return { reg, verifier, page, back, code: back.searchParams.get("code") };
  }
  return { web, base, person, register, mcp, token, connect, stop: () => { web.close(); rmSync(dataDir, { recursive: true, force: true }); } };
}

describe("Sign in with Instar for AI apps", () => {
  it("tells an app with no key where to sign in, and publishes both metadata documents", async () => {
    const t = await start();
    try {
      for (const method of ["initialize", "tools/list"]) {
        const r = await t.mcp(null, method);
        expect(r.status).toBe(401);
        expect(r.headers.get("www-authenticate")).toBe('Bearer resource_metadata="http://127.0.0.1/.well-known/oauth-protected-resource/mcp"');
      }
      const pr = await (await fetch(`${t.base}/.well-known/oauth-protected-resource/mcp`)).json();
      expect(pr).toMatchObject({ resource: "http://127.0.0.1/mcp", authorization_servers: ["http://127.0.0.1"] });
      const as = await (await fetch(`${t.base}/.well-known/oauth-authorization-server`)).json();
      expect(as).toMatchObject({ issuer: "http://127.0.0.1", authorization_endpoint: "http://127.0.0.1/authorize", token_endpoint: "http://127.0.0.1/token", registration_endpoint: "http://127.0.0.1/register", code_challenge_methods_supported: ["S256"] });
    } finally { t.stop(); }
  });

  it("registers only https or loopback return addresses", async () => {
    const t = await start();
    try {
      expect((await t.register({ client_name: "Claude", redirect_uris: [CALLBACK] })).status).toBe(201);
      expect((await t.register({ client_name: "Desktop", redirect_uris: ["http://127.0.0.1:33418/callback"] })).status).toBe(201);
      expect((await t.register({ redirect_uris: ["http://evil.example/cb"] })).status).toBe(400);
      expect((await t.register({ redirect_uris: ["javascript:alert(1)"] })).status).toBe(400);
      expect((await t.register({})).status).toBe(400);
    } finally { t.stop(); }
  });

  it("a signed-out person is sent to sign in first, and a wrong return address is refused on the page", async () => {
    const t = await start();
    try {
      const reg = await (await t.register({ client_name: "Claude", redirect_uris: [CALLBACK] })).json();
      const q = new URLSearchParams({ response_type: "code", client_id: reg.client_id, redirect_uri: CALLBACK, code_challenge: "a".repeat(43), code_challenge_method: "S256", state: "x" });
      const r = await fetch(`${t.base}/authorize?${q}`, { redirect: "manual" });
      expect(r.status).toBe(302);
      expect(r.headers.get("location")).toMatch(/^\/auth\/mcg\/start\?next=%2Fauthorize%3F/);
      q.set("redirect_uri", "https://evil.example/cb");
      const bad = await fetch(`${t.base}/authorize?${q}`, { redirect: "manual" });
      expect(bad.status).toBe(400);
      expect(await bad.text()).toContain("did not register");
    } finally { t.stop(); }
  });

  it("Allow gives a full-access sign-in by default that works on /mcp, refreshes in place, and is listed once in Settings", async () => {
    const t = await start();
    try {
      const owner = await t.person("Maggot", "owner");
      const c = await t.connect(owner);
      const html = await c.page.text();
      expect(html).toContain("Connect Claude to Instar");
      expect(html).toMatch(/value="full" checked/);
      expect(c.page.headers.get("content-security-policy")).toContain("form-action 'self' https://claude.ai");
      expect(c.back.origin + c.back.pathname).toBe(CALLBACK);
      expect(c.back.searchParams.get("state")).toBe("st4te");

      // a wrong verifier spends the code
      const wrong = await t.token({ grant_type: "authorization_code", code: c.code!, client_id: c.reg.client_id, redirect_uri: CALLBACK, code_verifier: "x".repeat(43) });
      expect(wrong.status).toBe(400);
      expect((await t.token({ grant_type: "authorization_code", code: c.code!, client_id: c.reg.client_id, redirect_uri: CALLBACK, code_verifier: c.verifier })).status).toBe(400);

      const c2 = await t.connect(owner);
      const got = await (await t.token({ grant_type: "authorization_code", code: c2.code!, client_id: c2.reg.client_id, redirect_uri: CALLBACK, code_verifier: c2.verifier })).json();
      expect(got).toMatchObject({ token_type: "Bearer", expires_in: 86400 });
      expect(got.access_token.startsWith("instar_ai_")).toBe(true);
      expect(JSON.stringify(t.web.store.load())).not.toContain(got.access_token);
      expect(JSON.stringify(t.web.store.load())).not.toContain(got.refresh_token);
      const status = JSON.parse((await (await t.mcp(got.access_token, "tools/call", { name: "status", arguments: {} })).json()).result.content[0].text);
      expect(status.you).toMatchObject({ name: "AI: Claude", role: "owner", kind: "ai" });
      expect(status.access).toBe("full access, owner level");

      // refresh: new keys, same sign-in, the old access key stops
      const fresh = await (await t.token({ grant_type: "refresh_token", refresh_token: got.refresh_token, client_id: c2.reg.client_id })).json();
      expect(fresh.access_token).not.toBe(got.access_token);
      expect((await t.mcp(got.access_token, "tools/list")).status).toBe(401);
      expect((await t.mcp(fresh.access_token, "tools/list")).status).toBe(200);
      expect((await t.token({ grant_type: "refresh_token", refresh_token: got.refresh_token })).status).toBe(400);
      const view = await (await owner.get("/api/ai-access")).json();
      expect(view.signins.filter((x: { name: string }) => x.name === "Claude")).toHaveLength(1);

      // a used-up access key says so, so the app refreshes
      const s = t.web.store.load(); s.tokens.find((x) => x.name === "Claude")!.accessUntil = Date.now() - 1; t.web.store.save(s);
      const old = await t.mcp(fresh.access_token, "tools/list");
      expect(old.status).toBe(401);
      expect(old.headers.get("www-authenticate")).toContain('error="invalid_token"');
      expect((await old.json()).error).toMatch(/ran out/);

      // switched off in Settings: refresh is refused too
      const id = view.signins.find((x: { name: string }) => x.name === "Claude").id;
      expect((await owner.post(`/api/ai-access/${id}/switch-off`)).status).toBe(200);
      expect((await t.token({ grant_type: "refresh_token", refresh_token: fresh.refresh_token })).status).toBe(400);
    } finally { t.stop(); }
  });

  it("read only and Cancel do what they say, and an app never gets more than its person", async () => {
    const t = await start();
    try {
      await t.person("Maggot", "owner");
      const reader = await t.person("Rea", "reader");
      const no = await t.connect(reader, "full", "deny");
      expect(no.code).toBeNull();
      expect(no.back.searchParams.get("error")).toBe("access_denied");

      const r = await t.connect(reader, "read");
      const got = await (await t.token({ grant_type: "authorization_code", code: r.code!, client_id: r.reg.client_id, redirect_uri: CALLBACK, code_verifier: r.verifier })).json();
      const add = await (await t.mcp(got.access_token, "tools/call", { name: "add_comment", arguments: { chapter: 1, text: "hi" } })).json();
      expect(add.result.isError).toBe(true);
      const tools = (await (await t.mcp(got.access_token, "tools/list")).json()).result.tools.map((x: { name: string }) => x.name);
      expect(tools).not.toContain("invite_person");
    } finally { t.stop(); }
  });

  it("counts every registration from one place, and keyless looks at /mcp never lock out good keys", async () => {
    const t = await start();
    try {
      for (let i = 0; i < 30; i++) expect((await t.register({ client_name: `App ${i}`, redirect_uris: [CALLBACK] })).status).toBe(201);
      expect((await t.register({ client_name: "One more", redirect_uris: [CALLBACK] })).status).toBe(429);
      expect((await t.register(null)).status).toBe(429);

      const owner = await t.person("Maggot", "owner");
      for (let i = 0; i < 25; i++) expect((await t.mcp(null, "initialize")).status).toBe(401);
      const k = t.web.createToken("test", "Old key", "ai");
      expect((await t.mcp(k.token, "tools/list")).status).toBe(200);
      expect(owner).toBeTruthy();
    } finally { t.stop(); }
  });

  it("a malformed ask is shown on Instar's page, never sent on to the app's address", async () => {
    const t = await start();
    try {
      const reg = await (await t.register({ client_name: "Claude", redirect_uris: [CALLBACK] })).json();
      const q = new URLSearchParams({ response_type: "token", client_id: reg.client_id, redirect_uri: CALLBACK, code_challenge: "a".repeat(43), code_challenge_method: "S256" });
      const r = await fetch(`${t.base}/authorize?${q}`, { redirect: "manual" });
      expect(r.status).toBe(400);
      expect(r.headers.get("location")).toBeNull();
      q.set("response_type", "code"); q.set("code_challenge_method", "plain");
      expect((await fetch(`${t.base}/authorize?${q}`, { redirect: "manual" })).status).toBe(400);
    } finally { t.stop(); }
  });

  it("keys are only for /mcp, and connecting the same app again replaces the older sign-in", async () => {
    const t = await start();
    try {
      const owner = await t.person("Maggot", "owner");
      const c = await t.connect(owner);
      const wrongRes = await t.token({ grant_type: "authorization_code", code: c.code!, client_id: c.reg.client_id, redirect_uri: CALLBACK, code_verifier: c.verifier, resource: "https://other.example/mcp" });
      expect(wrongRes.status).toBe(400);
      expect((await wrongRes.json()).error).toBe("invalid_target");
      const got = await (await t.token({ grant_type: "authorization_code", code: c.code!, client_id: c.reg.client_id, redirect_uri: CALLBACK, code_verifier: c.verifier, resource: "http://127.0.0.1/mcp" })).json();
      expect(got.access_token).toBeTruthy();

      // the same app (same client_id) asks again: the older sign-in is switched off, Settings shows one working
      const verifier = b64u(randomBytes(32));
      const challenge = b64u(createHash("sha256").update(verifier).digest());
      const allow = await fetch(`${t.base}/authorize`, {
        method: "POST", redirect: "manual",
        headers: { cookie: owner.cookie, "content-type": "application/x-www-form-urlencoded", origin: t.base, "sec-fetch-site": "same-origin" },
        body: new URLSearchParams({ client_id: c.reg.client_id, redirect_uri: CALLBACK, state: "s", code_challenge: challenge, answer: "allow" }).toString()
      });
      const code = new URL(allow.headers.get("location")!).searchParams.get("code")!;
      const again = await (await t.token({ grant_type: "authorization_code", code, client_id: c.reg.client_id, redirect_uri: CALLBACK, code_verifier: verifier })).json();
      expect((await t.mcp(got.access_token, "tools/list")).status).toBe(401);
      expect((await t.mcp(again.access_token, "tools/list")).status).toBe(200);
      const view = await (await owner.get("/api/ai-access")).json();
      expect(view.signins.filter((x: { name: string; state: string }) => x.name === "Claude" && x.state === "working")).toHaveLength(1);

      // a stale refresh key from a shared address does not lock out the next one
      for (let i = 0; i < 25; i++) expect((await t.token({ grant_type: "refresh_token", refresh_token: "instar_refresh_nope" })).status).toBe(400);
      expect((await t.token({ grant_type: "refresh_token", refresh_token: again.refresh_token })).status).toBe(200);
    } finally { t.stop(); }
  });

  it("sign-in never goes on to another site", () => {
    expect(safeNext("/authorize?x=1")).toBe("/authorize?x=1");
    expect(safeNext("/\\evil.example")).toBe("/");
    expect(safeNext("//evil.example")).toBe("/");
    expect(safeNext("https://evil.example")).toBe("/");
    expect(safeNext(null)).toBe("/");
    expect(safeNext("/\t/evil.example")).toBe("/");
    expect(safeNext(decodeURIComponent("/%09/evil.example"))).toBe("/");
    expect(safeNext("/\n/evil.example")).toBe("/");
    expect(safeNext("/\r\n/evil.example")).toBe("/");
  });

  it("a chapter held by an AI sign-in that ended is free again", () => {
    const s = emptyState();
    s.people.push({ id: "p1", name: "Ed", role: "editor", removed: true } as never);
    s.tokens.push({ id: "off", kind: "ai", revoked: true } as never, { id: "late", kind: "ai", expiresAt: Date.now() - 1 } as never,
      { id: "gone", kind: "ai", personId: "p1" } as never, { id: "ok", kind: "ai" } as never);
    for (const [i, id] of ["off", "late", "gone", "ok"].entries()) s.locks.push({ chapter: i + 1, holderId: `ai:${id}`, holderName: id, holderKind: "ai", since: 0 });
    s.locks.push({ chapter: 9, holderId: "p2", holderName: "Ann", holderKind: "person", since: 0 });
    expect(liveLocks(s).map((l) => l.chapter)).toEqual([4, 9]);
  });

  it("the Allow answer must come from Instar's own page", async () => {
    const t = await start();
    try {
      const owner = await t.person("Maggot", "owner");
      const reg = await (await t.register({ client_name: "Claude", redirect_uris: [CALLBACK] })).json();
      const r = await fetch(`${t.base}/authorize`, {
        method: "POST", redirect: "manual",
        headers: { cookie: owner.cookie, "content-type": "application/x-www-form-urlencoded", origin: "https://evil.example", "sec-fetch-site": "cross-site" },
        body: new URLSearchParams({ client_id: reg.client_id, redirect_uri: CALLBACK, code_challenge: "a".repeat(43), answer: "allow" }).toString()
      });
      expect(r.status).toBe(403);
    } finally { t.stop(); }
  });
});
