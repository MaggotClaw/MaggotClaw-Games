// Web Instar - the server (Instar Blueprint 5.4). Plain node:http, no
// framework and no npm packages at run time, so it bundles into one file that
// runs on the VPS's Node 18 (web/build.mjs) and runs as TypeScript on MCG.
//
//   /                     the reader/editor page (web/public), signed in
//   /invite#<code>        accept an invitation (then Sign in with MaggotClaw); the
//                         code is after the #, so it never reaches a server log
//   /auth/mcg/*           Sign in with MaggotClaw (web/mcg.ts)
//   /api/*                the page's JSON API (session cookie)
//   /api/sync             the author's PC sends the book up (sync token)
//   /mcp                  the AI door over HTTPS (AI token, MCP JSON-RPC)
//   /ai/*                 the same book as Markdown or JSON (AI token, GET only; web/aidoor.ts)
//   /llms.txt             what is here for AIs and how to get in (public, no book text)
//   /sso/unlinked         the hub's notice (127.0.0.1 + signed only)
//   /healthz              "ok"
//
// Who may do what lives in web/core.ts; this file is only HTTP, cookies,
// tokens and limits.

import { createHash, randomBytes } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, resolve, sep } from "node:path";
import { atLeast, createInstar, handleWebRpc, isRole, WebError, type Actor, type Person, type Role, type State } from "./core.ts";
import { b64u, createMcg, type McgOptions } from "./mcg.ts";
import { createStore } from "./store.ts";
import { aiPage } from "./aidoor.ts";

export interface WebOptions {
  dataDir: string;
  localBook?: string;          // PC only: read this workspace folder, read-only
  publicDir: string;
  publicUrl: string;           // https://instar.maggotclawgames.com (or http://127.0.0.1:8102 on a PC)
  project: string;
  version: string;
  mcg: Omit<McgOptions, "site" | "redirect"> & { site?: string; redirect?: string };
  maxSyncBytes?: number;
  log?: (line: string) => void;
}

const DAY = 86_400_000;
const SESSION_DAYS = 30;
const MAX_SESSIONS = 10;
const JSON_LIMIT = 1_000_000;
// AI door reads per key per hour (AI door, 2026-12-06)
export const AI_READS_PER_HOUR = 120;

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
export const newSecret = (prefix: string) => `${prefix}${b64u(randomBytes(32))}`;
const newId = () => b64u(randomBytes(9));

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".json": "application/json", ".webmanifest": "application/manifest+json",
  ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8"
};

// Pages carry no inline script, so the policy can be strict.
const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; frame-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self' https://account.maggotclawgames.com";

export function createWebServer(opts: WebOptions) {
  const store = createStore(opts.dataDir, opts.localBook);
  const secure = opts.publicUrl.startsWith("https://");
  const publicUrl = opts.publicUrl.replace(/\/$/, "");
  const SID = secure ? "__Host-instar_sid" : "instar_sid";
  const PRE = secure ? "__Host-instar_mcg" : "instar_mcg";
  // a signed-in MaggotClaw account that is not on the list (may only ask to be let in), 2026-10-22
  const APP = secure ? "__Host-instar_req" : "instar_req";
  const APPLICANT_HOURS = 24;
  const log = opts.log ?? ((line: string) => process.stderr.write(line + "\n"));
  const mcg = createMcg({ site: "instar", redirect: `${publicUrl}/auth/mcg/callback`, ...opts.mcg });
  const publicDir = resolve(opts.publicDir);

  const instar = createInstar({
    project: opts.project,
    programVersion: opts.version,
    readBook: store.readBook,
    state: store.load,
    save: store.save,
    writeProposal: store.writeProposal,
    readProposal: store.readProposal,
    now: () => Date.now(),
    newId
  });

  // ---- small helpers -------------------------------------------------------------

  function send(res: ServerResponse, status: number, body: string | Buffer, type = "application/json; charset=utf-8", extra: Record<string, string | string[]> = {}) {
    res.writeHead(status, {
      "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer", "x-frame-options": "DENY", "content-security-policy": CSP,
      "cross-origin-opener-policy": "same-origin", ...extra
    });
    res.end(body);
  }
  const json = (res: ServerResponse, status: number, value: unknown, extra: Record<string, string | string[]> = {}) => send(res, status, JSON.stringify(value), undefined, extra);
  const redirect = (res: ServerResponse, to: string, extra: Record<string, string | string[]> = {}) => { res.writeHead(302, { location: to, "cache-control": "no-store", ...extra }); res.end(); };

  function cookies(req: IncomingMessage): Record<string, string> {
    const out: Record<string, string> = {};
    for (const part of String(req.headers.cookie || "").split(";")) {
      const i = part.indexOf("=");
      if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    }
    return out;
  }
  const cookie = (name: string, value: string, maxAgeSeconds: number) =>
    `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure ? "; Secure" : ""}`;

  // X-Real-IP is believed only from Caddy on the same machine.
  function clientIp(req: IncomingMessage): string {
    const ra = req.socket.remoteAddress || "";
    const local = ra === "127.0.0.1" || ra === "::1" || ra === "::ffff:127.0.0.1";
    return local && typeof req.headers["x-real-ip"] === "string" ? req.headers["x-real-ip"] : ra;
  }

  // Every write must come from this site's own pages.
  function sameOrigin(req: IncomingMessage): boolean {
    const site = String(req.headers["sec-fetch-site"] || "");
    if (site === "cross-site") return false;
    const origin = req.headers.origin;
    if (!origin) return site === "same-origin" || site === "";
    try { return new URL(origin).host === req.headers.host; } catch { return false; }
  }

  // Failures per IP per bucket, 15-minute windows.
  const strikes = new Map<string, { n: number; at: number }>();
  const limited = (req: IncomingMessage, bucket: string, max: number) => {
    const s = strikes.get(`${bucket}:${clientIp(req)}`);
    return !!s && Date.now() - s.at < 15 * 60_000 && s.n >= max;
  };
  const strike = (req: IncomingMessage, bucket: string) => {
    const key = `${bucket}:${clientIp(req)}`;
    const s = strikes.get(key);
    if (!s || Date.now() - s.at > 15 * 60_000) strikes.set(key, { n: 1, at: Date.now() }); else s.n++;
    if (strikes.size > 10_000) strikes.delete(strikes.keys().next().value as string);
  };

  function readBody(req: IncomingMessage, limit: number): Promise<string | null> {
    return new Promise((done) => {
      const declared = Number(req.headers["content-length"] || 0);
      if (declared > limit) { req.resume(); done(null); return; }
      const chunks: Buffer[] = []; let size = 0; let over = false;
      req.on("data", (d: Buffer) => { size += d.length; if (size > limit) { over = true; req.destroy(); } else chunks.push(d); });
      req.on("end", () => done(over ? null : Buffer.concat(chunks).toString("utf8")));
      req.on("error", () => done(null));
    });
  }
  async function readJson(req: IncomingMessage, limit = JSON_LIMIT): Promise<Record<string, unknown>> {
    if (!/^application\/json\b/i.test(String(req.headers["content-type"] || ""))) throw new WebError("Send JSON.", 415);
    const body = await readBody(req, limit);
    if (body == null) throw new WebError("That is too big.", 413);
    try { const v = JSON.parse(body || "{}"); if (v && typeof v === "object") return v as Record<string, unknown>; } catch { /* fall through */ }
    throw new WebError("That is not valid JSON.");
  }

  // ---- who is asking -------------------------------------------------------------

  function personFromSession(req: IncomingMessage): Person | null {
    const sid = cookies(req)[SID];
    if (!sid) return null;
    const s = store.load();
    const hash = sha256(sid);
    const session = s.sessions.find((x) => x.hash === hash && x.expiresAt > Date.now());
    if (!session) return null;
    const person = s.people.find((p) => p.id === session.personId && !p.removed) ?? null;
    if (person && (!person.lastSeenAt || Date.now() - person.lastSeenAt > 10 * 60_000)) {
      person.lastSeenAt = Date.now();
      store.save(s);
    }
    return person;
  }
  const actorOf = (p: Person): Actor => ({ id: p.id, name: p.name, role: p.role, kind: "person" });

  // A clear 401 for an AI: no key at all, or a key that is wrong or was revoked (guide walk, 2026-12-06).
  const noAiKey = (req: IncomingMessage) => /^Bearer\s+\S+$/i.test(String(req.headers.authorization || ""))
    ? "This Instar AI key is not known, or it was revoked. Ask the author for a new one. See /llms.txt"
    : "An Instar AI key is required (Authorization: Bearer ...). See /llms.txt";
  function tokenFrom(req: IncomingMessage, kind: "ai" | "sync") {
    const m = String(req.headers.authorization || "").match(/^Bearer\s+(\S+)$/i);
    if (!m) return null;
    const s = store.load();
    const hash = sha256(m[1]);
    const token = s.tokens.find((t) => t.hash === hash && t.kind === kind && !t.revoked);
    if (!token) return null;
    if (!token.lastUsedAt || Date.now() - token.lastUsedAt > 60_000) { token.lastUsedAt = Date.now(); store.save(s); }
    return token;
  }

  function startSession(personId: string): string {
    const sid = b64u(randomBytes(32));
    instar.mutate((s) => {
      s.sessions = s.sessions.filter((x) => x.expiresAt > Date.now());
      const mine = s.sessions.filter((x) => x.personId === personId).sort((a, b) => a.createdAt - b.createdAt);
      while (mine.length >= MAX_SESSIONS) { const old = mine.shift()!; s.sessions = s.sessions.filter((x) => x !== old); }
      s.sessions.push({ hash: sha256(sid), personId, createdAt: Date.now(), expiresAt: Date.now() + SESSION_DAYS * DAY });
    });
    return cookie(SID, sid, SESSION_DAYS * 86_400);
  }

  // ---- applicants: signed in with MaggotClaw, not on the list --------------------------------

  function startApplicant(sub: string): string {
    const tok = b64u(randomBytes(32));
    instar.mutate((s) => {
      s.applicants = s.applicants.filter((x) => x.expiresAt > Date.now() && x.sub !== sub);
      if (s.applicants.length > 5000) s.applicants.splice(0, s.applicants.length - 5000);
      s.applicants.push({ hash: sha256(tok), sub, createdAt: Date.now(), expiresAt: Date.now() + APPLICANT_HOURS * 3600_000 });
    });
    return cookie(APP, tok, APPLICANT_HOURS * 3600);
  }
  function applicantSub(req: IncomingMessage): string | null {
    const tok = cookies(req)[APP];
    if (!tok) return null;
    const hash = sha256(tok);
    const a = store.load().applicants.find((x) => x.hash === hash && x.expiresAt > Date.now());
    return a ? a.sub : null;
  }
  function endApplicant(req: IncomingMessage) {
    const tok = cookies(req)[APP];
    if (tok) instar.mutate((s) => { s.applicants = s.applicants.filter((x) => x.hash !== sha256(tok)); });
  }

  // ---- invitations ------------------------------------------------------------------

  function findInvite(s: State, code: string) {
    const hash = sha256(code);
    return s.invites.find((i) => i.codeHash === hash) ?? null;
  }
  function inviteProblem(s: State, code: string): string | null {
    const inv = findInvite(s, code);
    if (!inv) return "That invitation link is not valid.";
    if (inv.usedBy) return "That invitation has already been used. Ask the author for a new one.";
    if (inv.expiresAt < Date.now()) return "That invitation has expired. Ask the author for a new one.";
    return null;
  }

  // Accept an invitation for a MaggotClaw account (sub), or - only when
  // MaggotClaw sign-in is switched off, e.g. on a PC - for the link itself.
  function acceptInvite(code: string, sub: string | null): Person {
    return instar.mutate((s) => {
      const problem = inviteProblem(s, code);
      if (problem) throw new WebError(problem, 410);
      const inv = findInvite(s, code)!;
      let person = sub ? s.people.find((p) => p.sub === sub && !p.removed) ?? null : null;
      if (person) {
        if (atLeast(inv.role, person.role) && inv.role !== person.role) person.role = inv.role;
      } else {
        person = { id: newId(), name: inv.name, role: inv.role, sub, createdAt: Date.now(), lastSeenAt: Date.now() };
        s.people.push(person);
      }
      inv.usedBy = person.id; inv.usedAt = Date.now();
      instar.log(s, { id: person.id, name: person.name, role: person.role, kind: "person" }, "joined", `as ${person.role}${sub ? " (MaggotClaw account)" : ""}`);
      return person;
    });
  }

  function createInvite(by: string, name: unknown, role: unknown, days: unknown) {
    const cleanName = String(name ?? "").replace(/[\u0000-\u001f]/g, "").trim().slice(0, 60);
    if (!cleanName) throw new WebError("Give the person a name (it is how they show up in the book's log).");
    if (!isRole(role)) throw new WebError("role must be owner, editor or reader.");
    const d = Math.min(30, Math.max(1, Number(days) || 7));
    const code = b64u(randomBytes(18));
    instar.mutate((s) => {
      s.invites.push({ codeHash: sha256(code), role, name: cleanName, createdBy: by, createdAt: Date.now(), expiresAt: Date.now() + d * DAY, usedBy: null, usedAt: null });
      instar.log(s, by === "command line" ? null : { id: by, name: by, role: "owner", kind: "person" }, "invited", `${cleanName} as ${role} (link valid ${d} days)`);
    });
    return { link: `${publicUrl}/invite#${code}`, name: cleanName, role, days: d };
  }

  // requests: only for kind "ai", and only when the owner ticks it (default off).
  // kind "ai-read" (AI door, 2026-12-06): a read-only ai key that reads as readAs (reader by default) and changes nothing.
  function createToken(by: string, name: unknown, kindIn: unknown, requests: unknown = false, readAs: unknown = "reader") {
    const cleanName = String(name ?? "").replace(/[\u0000-\u001f]/g, "").trim().slice(0, 40);
    if (!cleanName) throw new WebError("Name the token (who will use it, e.g. Claude, The Dog Pack, MCG sync).");
    if (kindIn !== "ai" && kindIn !== "sync" && kindIn !== "ai-read") throw new WebError("kind must be ai, ai-read or sync.");
    if (requests === true && kindIn !== "ai") throw new WebError("Only a full ai token can handle access requests.");
    const read = kindIn === "ai-read" ? (readAs === "editor" ? "editor" : readAs === "reader" || readAs == null ? "reader" : null) : undefined;
    if (read === null) throw new WebError("A read-only key reads as reader or editor.");
    const kind = kindIn === "sync" ? "sync" : "ai";
    const secret = newSecret(kind === "ai" ? "instar_ai_" : "instar_sync_");
    const id = newId();
    const mayRequests = requests === true;
    instar.mutate((s) => {
      s.tokens.push({ id, name: cleanName, kind, hash: sha256(secret), createdBy: by, createdAt: Date.now(), lastUsedAt: null, ...(mayRequests ? { requests: true } : {}), ...(read ? { read } : {}) });
      instar.log(s, null, "made a token", `${read ? `read-only ai (${read})` : kind} token "${cleanName}"${mayRequests ? " that may handle access requests" : ""} (by ${by})`);
    });
    return { id, name: cleanName, kind: read ? "ai-read" : kind, read: read ?? null, requests: mayRequests, token: secret };
  }

  // Reads per ai key per hour, in memory (a restart starts the count again).
  const reads = new Map<string, { n: number; at: number }>();
  function tooManyReads(tokenId: string): boolean {
    const r = reads.get(tokenId);
    if (!r || Date.now() - r.at > 3600_000) { reads.set(tokenId, { n: 1, at: Date.now() }); return false; }
    r.n++;
    return r.n > AI_READS_PER_HOUR;
  }
  // The log keeps the first read of each thing per key per hour, so reads never push out the book's own history.
  const readLogged = new Map<string, number>();
  function logRead(actor: Actor, whatIn: string) {
    const what = whatIn.slice(0, 120);
    const key = `${actor.id}\n${what}`;
    const at = readLogged.get(key);
    if (at && Date.now() - at < 3600_000) return;
    readLogged.set(key, Date.now());
    if (readLogged.size > 5000) readLogged.delete(readLogged.keys().next().value as string);
    instar.mutate((s) => { instar.log(s, actor, "read", what); });
  }
  function logToolRead(actor: Actor, call: { params?: { name?: unknown; arguments?: Record<string, unknown> } }, out: unknown) {
    const name = call.params?.name;
    if (name !== "read_chapter" && name !== "read_codex") return;
    const result = (out as { result?: { isError?: boolean; content?: Array<{ text?: string }> } } | null)?.result;
    if (!result || result.isError) return;
    let doc: { chapter?: unknown; part?: unknown; title?: unknown };
    try { doc = JSON.parse(result.content?.[0]?.text ?? ""); } catch { return; }
    if (name === "read_codex") return logRead(actor, `Codex ${String(doc.title ?? "")}`);
    const seg = Number(call.params?.arguments?.segment);
    logRead(actor, `Chapter ${Number(doc.chapter)} ${String(doc.part ?? "reader")}${Number.isInteger(seg) ? ` ${seg}` : ""}`);
  }
  // Only read-only keys are counted, and only their tool calls (full keys work as before, 2026-12-06 review).
  const toolCalls = (msg: unknown) => (Array.isArray(msg) ? msg : [msg]).filter((m) => m && typeof m === "object" && (m as { method?: unknown }).method === "tools/call") as Array<{ params?: { name?: unknown; arguments?: Record<string, unknown> } }>;
  const aiActor = (token: { id: string; name: string; requests?: boolean; read?: "reader" | "editor" }): Actor =>
    token.read
      ? { id: `ai:${token.id}`, name: `AI: ${token.name}`, role: token.read, kind: "ai", readOnly: true }
      : { id: `ai:${token.id}`, name: `AI: ${token.name}`, role: "editor", kind: "ai", mayHandleRequests: token.requests === true };

  // ---- static files -------------------------------------------------------------------

  function serveFile(res: ServerResponse, relative: string) {
    const full = resolve(publicDir, relative);
    if (!full.startsWith(publicDir + sep)) return send(res, 404, "not found", "text/plain");
    try {
      if (!statSync(full).isFile()) throw new Error("not a file");
      const type = TYPES[extname(full).toLowerCase()] ?? "application/octet-stream";
      // no-cache: the browser always checks, so a deploy never leaves anyone on an old page.
      send(res, 200, readFileSync(full), type, { "cache-control": relative === "index.html" ? "no-store" : "no-cache" });
    } catch {
      send(res, 404, "not found", "text/plain");
    }
  }

  // ---- routes ------------------------------------------------------------------------------

  async function route(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url || "/", "http://local");
    const p = url.pathname;
    const method = req.method || "GET";

    if (p === "/healthz") return send(res, 200, "ok", "text/plain");

    // hub -> Instar: "this person unlinked or deleted their MaggotClaw account"
    if (p === "/sso/unlinked" && method === "POST") {
      const body = await readBody(req, 10_000);
      if (body == null || !mcg.verifyIncoming(req, body, "/sso/unlinked")) return json(res, 401, { error: "refused" });
      let j: { sub?: unknown } = {};
      try { j = JSON.parse(body); } catch { return json(res, 400, { error: "bad json" }); }
      instar.mutate((s) => {
        const person = s.people.find((x) => x.sub === String(j.sub));
        if (!person) return;
        person.sub = null;
        s.sessions = s.sessions.filter((x) => x.personId !== person.id);
        instar.log(s, null, "account unlinked", `${person.name} unlinked their MaggotClaw account; signed out (a new invite brings them back)`);
      });
      return json(res, 200, { ok: true });
    }

    // ---- the AI door over HTTPS ----
    if (p === "/mcp") {
      if (method !== "POST") return json(res, 405, { error: "POST JSON-RPC to /mcp" }, { allow: "POST" });
      if (limited(req, "token", 20)) return json(res, 429, { error: "Too many bad tokens. Wait 15 minutes." });
      const token = tokenFrom(req, "ai");
      if (!token) { strike(req, "token"); return json(res, 401, { error: noAiKey(req) }, { "www-authenticate": "Bearer" }); }
      const actor = aiActor(token);
      const raw = await readBody(req, 2_000_000);
      if (raw == null) return json(res, 413, { error: "too big" });
      let msg: unknown;
      try { msg = JSON.parse(raw); } catch { return json(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }); }
      if (actor.readOnly) {
        const calls = toolCalls(msg);
        for (let i = 0; i < calls.length; i++) if (tooManyReads(token.id)) return json(res, 429, { error: `More than ${AI_READS_PER_HOUR} reads this hour with this key. Wait a while.` });
      }
      // Read-only keys: a read is logged only after it worked, and the line is built from what was read, never from the caller's arguments (2026-12-06 review round 2).
      const answer = (m: unknown) => {
        const out = handleWebRpc(instar, actor, (m && typeof m === "object" ? m : {}) as Record<string, never>, opts.version);
        if (actor.readOnly && toolCalls(m).length) logToolRead(actor, toolCalls(m)[0], out);
        return out;
      };
      if (Array.isArray(msg)) {
        const out = msg.map(answer).filter(Boolean);
        return out.length ? json(res, 200, out) : send(res, 202, "");
      }
      const out = answer(msg);
      return out ? json(res, 200, out) : send(res, 202, "");
    }

    // ---- the AI door as plain Markdown or JSON (AI door, 2026-12-06) ----
    if (p === "/ai" || p.startsWith("/ai/")) {
      if (method !== "GET" && method !== "HEAD") return json(res, 405, { error: "GET only. The AI door is read only." }, { allow: "GET, HEAD" });
      if (limited(req, "token", 20)) return json(res, 429, { error: "Too many bad keys. Wait 15 minutes." });
      const token = tokenFrom(req, "ai");
      if (!token) { strike(req, "token"); return json(res, 401, { error: noAiKey(req) }, { "www-authenticate": "Bearer" }); }
      if (method === "GET" && tooManyReads(token.id)) return json(res, 429, { error: `More than ${AI_READS_PER_HOUR} reads this hour with this key. Wait a while.` });
      const actor = aiActor(token);
      const page = aiPage(instar, actor, p, url.searchParams, publicUrl);
      if (page.read && method === "GET") logRead(actor, page.read);
      return send(res, page.status, page.body, page.type === "md" ? "text/markdown; charset=utf-8" : "application/json; charset=utf-8");
    }

    // ---- the author's PC sends the book up ----
    if (p.startsWith("/api/sync")) {
      if (limited(req, "token", 20)) return json(res, 429, { error: "Too many bad tokens. Wait 15 minutes." });
      const token = tokenFrom(req, "sync");
      if (!token) { strike(req, "token"); return json(res, 401, { error: "A sync token is required." }); }
      if (p === "/api/sync" && method === "POST") {
        const raw = await readBody(req, opts.maxSyncBytes ?? 80_000_000);
        if (raw == null) return json(res, 413, { error: "The book bundle is too big." });
        let bundle: unknown;
        try { bundle = JSON.parse(raw); } catch { return json(res, 400, { error: "not JSON" }); }
        const result = store.applySync(bundle);
        instar.mutate((s) => { s.lastSyncAt = Date.now(); instar.log(s, null, "book sent up", `${result.files} files from ${token.name}`); });
        log(`sync: ${result.files} files, ${result.bytes} bytes, from token ${token.name}`);
        return json(res, 200, { ok: true, ...result });
      }
      // The PC pulls changes people proposed, to put in its own "04 Proposed Changes".
      if (p === "/api/sync/proposals" && method === "GET") {
        const owner: Actor = { id: "sync", name: token.name, role: "owner", kind: "person" };
        const list = instar.proposals(owner).filter((x) => x.status !== "rejected").map((x) => ({ ...x, text: store.readProposal(x.file) }));
        return json(res, 200, { proposals: list });
      }
      return json(res, 404, { error: "not found" });
    }

    // ---- sign-in ----
    if (p === "/auth/mcg/start" && method === "GET") {
      if (!mcg.enabled()) return redirect(res, "/?e=mcg-off");
      if (limited(req, "signin", 20)) return send(res, 429, "Too many refused sign-ins from here. Wait 15 minutes.", "text/plain");
      const invite = url.searchParams.get("invite");
      const next = (url.searchParams.get("next") || "/").startsWith("/") && !(url.searchParams.get("next") || "").startsWith("//") ? url.searchParams.get("next") || "/" : "/";
      if (invite) { const problem = inviteProblem(store.load(), invite); if (problem) return redirect(res, `/invite#${encodeURIComponent(invite)}`); }
      const { id, url: to } = mcg.start(next, invite);
      return redirect(res, to, { "set-cookie": cookie(PRE, id, 600) });
    }
    if (p === "/auth/mcg/callback" && method === "GET") {
      if (url.searchParams.get("error")) return redirect(res, "/?e=cancelled", { "set-cookie": cookie(PRE, "", 0) });
      const r = await mcg.finish(cookies(req)[PRE], url.searchParams.get("code") || "", url.searchParams.get("state") || "");
      const clear = cookie(PRE, "", 0);
      if (!r.sub) { log(`sign-in failed: ${r.error}`); return redirect(res, `/?e=${encodeURIComponent(r.error || "failed")}`, { "set-cookie": clear }); }
      let person: Person | null = store.load().people.find((x) => x.sub === r.sub && !x.removed) ?? null;
      if (r.pending?.invite) {
        try { person = acceptInvite(r.pending.invite, r.sub); }
        catch (err) { return redirect(res, `/?e=${encodeURIComponent((err as Error).message)}`, { "set-cookie": clear }); }
      }
      if (!person) {
        // A MaggotClaw account that is not on the list (2026-10-22): no access to the book, but it may ASK to be let
        // in. It gets an applicant cookie that can only see and make its own request. Counted and logged (no ID).
        strike(req, "signin");
        instar.mutate((s) => { instar.log(s, null, "refused sign-in", "a MaggotClaw account that is not on the list (offered Request access)"); });
        return redirect(res, "/#/request", { "set-cookie": [clear, startApplicant(r.sub)] });
      }
      const signedIn = person;
      instar.mutate((s) => {
        const p = s.people.find((x) => x.id === signedIn.id);
        if (p) p.lastSeenAt = Date.now();
        instar.log(s, { id: signedIn.id, name: signedIn.name, role: signedIn.role, kind: "person" }, "signed in", `as ${signedIn.role}`);
      });
      return redirect(res, r.pending?.next || "/", { "set-cookie": [clear, cookie(APP, "", 0), startSession(person.id)] });
    }

    if (p.startsWith("/api/")) {
      if (method !== "GET" && method !== "HEAD" && !sameOrigin(req)) return json(res, 403, { error: "cross-site request refused" });

      // ---- open to anyone ----
      if (p === "/api/invite/check" && method === "POST") {
        if (limited(req, "invite", 30)) return json(res, 429, { error: "Too many tries. Wait 15 minutes." });
        const { code } = await readJson(req);
        const s = store.load();
        const problem = inviteProblem(s, String(code ?? ""));
        if (problem) { strike(req, "invite"); return json(res, 200, { ok: false, problem }); }
        const inv = findInvite(s, String(code))!;
        return json(res, 200, { ok: true, name: inv.name, role: inv.role, mcg: mcg.enabled() });
      }
      if (p === "/api/invite/accept" && method === "POST") {
        if (mcg.enabled()) return json(res, 400, { error: "Sign in with MaggotClaw to accept this invitation." });
        if (limited(req, "invite", 30)) return json(res, 429, { error: "Too many tries. Wait 15 minutes." });
        const { code } = await readJson(req);
        try {
          const person = acceptInvite(String(code ?? ""), null);
          return json(res, 200, { ok: true }, { "set-cookie": startSession(person.id) });
        } catch (err) { strike(req, "invite"); throw err; }
      }
      const person = personFromSession(req);
      if (p === "/api/me") {
        let applicant: unknown = null;
        const extra: string[] = [];
        if (!person) {
          const sub = applicantSub(req);
          if (sub) {
            const mine = instar.myRequest(sub);
            // approved since they asked: turn the applicant cookie into a normal session right here
            const nowIn = mine.status === "approved" ? store.load().people.find((x) => x.sub === sub && !x.removed) : null;
            if (nowIn) {
              endApplicant(req);
              extra.push(cookie(APP, "", 0), startSession(nowIn.id));
              instar.mutate((s) => { instar.log(s, { id: nowIn.id, name: nowIn.name, role: nowIn.role, kind: "person" }, "signed in", `as ${nowIn.role} (request approved)`); });
              return json(res, 200, { person: { id: nowIn.id, name: nowIn.name, role: nowIn.role, linked: true }, applicant: null, mcg: mcg.enabled(), project: opts.project, version: opts.version }, { "set-cookie": extra });
            }
            applicant = mine;
          }
        }
        const waitingRequests = person?.role === "owner" ? store.load().requests.filter((x) => x.status === "waiting").length : undefined;
        return json(res, 200, { person: person ? { id: person.id, name: person.name, role: person.role, linked: !!person.sub } : null, applicant, waitingRequests, mcg: mcg.enabled(), project: opts.project, version: opts.version });
      }
      if (p === "/api/logout" && method === "POST") {
        const sid = cookies(req)[SID];
        if (sid) instar.mutate((s) => { s.sessions = s.sessions.filter((x) => x.hash !== sha256(sid)); });
        endApplicant(req);
        return json(res, 200, { ok: true }, { "set-cookie": [cookie(SID, "", 0), cookie(APP, "", 0)] });
      }
      // ---- access requests: the applicant's own (2026-10-22) ----
      if (p === "/api/request") {
        const sub = applicantSub(req);
        if (!sub) return json(res, 401, { error: "Sign in with MaggotClaw first." });
        if (method === "GET") return json(res, 200, instar.myRequest(sub));
        if (method === "POST") {
          if (limited(req, "request", 10)) return json(res, 429, { error: "Too many tries. Wait 15 minutes." });
          strike(req, "request");
          const body = await readJson(req, 10_000);
          return json(res, 200, instar.submitRequest(sub, body));
        }
        return json(res, 405, { error: "GET or POST" });
      }
      if (!person) return json(res, 401, { error: "Sign in first." });
      const actor = actorOf(person);
      const owner = () => { if (person.role !== "owner") throw new WebError("Only the author can do that.", 403); };
      let m: RegExpMatchArray | null;

      if (p === "/api/status") return json(res, 200, instar.status(actor));
      if (p === "/api/chapters" && method === "GET") return json(res, 200, instar.chapters(actor.role));
      if ((m = p.match(/^\/api\/chapters\/(\d+)$/)) && method === "GET") {
        return json(res, 200, instar.readChapter(actor.role, { chapter: m[1], part: url.searchParams.get("part") || "reader", segment: url.searchParams.get("segment") ?? undefined }));
      }
      if ((m = p.match(/^\/api\/chapters\/(\d+)\/checkout$/)) && method === "POST") return json(res, 200, instar.checkout(actor, m[1]));
      if ((m = p.match(/^\/api\/chapters\/(\d+)\/checkin$/)) && method === "POST") {
        const body = await readJson(req);
        return json(res, 200, instar.checkin(actor, m[1], body.force === true));
      }
      if (p === "/api/locks") return json(res, 200, instar.whoHas());
      if (p === "/api/codex") return json(res, 200, instar.codex(actor.role));
      if ((m = p.match(/^\/api\/codex\/([a-z0-9-]+)$/))) return json(res, 200, instar.readCodex(actor.role, m[1]));
      if (p === "/api/registry") return json(res, 200, instar.registrySearch(actor.role, url.searchParams.get("q")));
      if (p === "/api/canon" && method === "POST") {
        const { text } = await readJson(req, 2_000_000);
        return json(res, 200, instar.canonIn(actor.role, String(text ?? "")));
      }
      if (p === "/api/comments" && method === "GET") return json(res, 200, instar.comments(actor, url.searchParams.get("chapter")));
      if (p === "/api/comments" && method === "POST") return json(res, 200, instar.addComment(actor, await readJson(req)));
      if ((m = p.match(/^\/api\/comments\/([A-Za-z0-9_-]+)$/)) && method === "POST") return json(res, 200, instar.answerComment(actor, m[1], await readJson(req)));
      if (p === "/api/proposals" && method === "GET") return json(res, 200, instar.proposals(actor, url.searchParams.get("status") || undefined));
      if (p === "/api/proposals" && method === "POST") return json(res, 200, instar.propose(actor, await readJson(req, 2_000_000)));
      if ((m = p.match(/^\/api\/proposals\/([A-Za-z0-9_-]+)$/)) && method === "GET") return json(res, 200, instar.proposalText(actor, m[1]));
      if ((m = p.match(/^\/api\/proposals\/([A-Za-z0-9_-]+)\/decide$/)) && method === "POST") {
        const body = await readJson(req);
        return json(res, 200, instar.decide(actor, m[1], body.decision, body.reason));
      }

      // ---- the author's page: people, invitations, tokens, log ----
      if (p === "/api/log") { owner(); return json(res, 200, store.load().log.slice(-500).reverse()); }
      if (p === "/api/people" && method === "GET") {
        owner();
        const s = store.load();
        return json(res, 200, {
          people: s.people.filter((x) => !x.removed).map((x) => ({ id: x.id, name: x.name, role: x.role, linked: !!x.sub, createdAt: x.createdAt, lastSeenAt: x.lastSeenAt })),
          invites: s.invites.filter((i) => !i.usedBy && i.expiresAt > Date.now()).map((i) => ({ id: i.codeHash.slice(0, 12), name: i.name, role: i.role, expiresAt: i.expiresAt })),
          tokens: s.tokens.filter((t) => !t.revoked).map((t) => ({ id: t.id, name: t.name, kind: t.kind, read: t.read ?? null, requests: t.requests === true, createdAt: t.createdAt, lastUsedAt: t.lastUsedAt })),
          waitingRequests: s.requests.filter((r) => r.status === "waiting").length
        });
      }
      if ((m = p.match(/^\/api\/people\/([A-Za-z0-9_-]+)$/)) && method === "POST") {
        owner();
        const body = await readJson(req);
        const targetId = m[1];
        return json(res, 200, instar.mutate((s) => {
          const target = s.people.find((x) => x.id === targetId && !x.removed);
          if (!target) throw new WebError("No such person.", 404);
          if (target.id === person.id) throw new WebError("You cannot change your own access here.");
          if (body.remove === true) {
            target.removed = true;
            s.sessions = s.sessions.filter((x) => x.personId !== target.id);
            s.locks = s.locks.filter((l) => l.holderId !== target.id);
            instar.log(s, actor, "removed", target.name);
          } else if (isRole(body.role)) {
            target.role = body.role as Role;
            instar.log(s, actor, "changed access", `${target.name} is now ${target.role}`);
          } else throw new WebError("Say role or remove.");
          return { ok: true };
        }));
      }
      if (p === "/api/invites" && method === "POST") {
        owner();
        const body = await readJson(req);
        return json(res, 200, createInvite(person.name, body.name, body.role, body.days));
      }
      if ((m = p.match(/^\/api\/invites\/([a-f0-9]{12})\/cancel$/)) && method === "POST") {
        owner();
        const prefix = m[1];
        return json(res, 200, instar.mutate((s) => {
          const before = s.invites.length;
          s.invites = s.invites.filter((i) => !(i.codeHash.startsWith(prefix) && !i.usedBy));
          return { cancelled: before - s.invites.length };
        }));
      }
      if (p === "/api/tokens" && method === "POST") {
        owner();
        const body = await readJson(req);
        return json(res, 200, createToken(person.name, body.name, body.kind, body.requests === true, body.readAs));
      }
      // ---- access requests: the author's side (2026-10-22) ----
      if (p === "/api/requests" && method === "GET") { owner(); return json(res, 200, instar.listRequests(actor)); }
      if ((m = p.match(/^\/api\/requests\/([A-Za-z0-9_-]+)\/decide$/)) && method === "POST") {
        owner();
        const body = await readJson(req);
        return json(res, 200, instar.decideRequest(actor, m[1], body));
      }
      if ((m = p.match(/^\/api\/tokens\/([A-Za-z0-9_-]+)\/revoke$/)) && method === "POST") {
        owner();
        const tokenId = m[1];
        return json(res, 200, instar.mutate((s) => {
          const t = s.tokens.find((x) => x.id === tokenId);
          if (!t) throw new WebError("No such token.", 404);
          t.revoked = true;
          s.locks = s.locks.filter((l) => l.holderId !== `ai:${t.id}`);
          instar.log(s, actor, "revoked a token", `${t.kind} token "${t.name}"`);
          return { ok: true };
        }));
      }
      return json(res, 404, { error: "not found" });
    }

    // ---- pages ----
    if (method !== "GET" && method !== "HEAD") return send(res, 405, "method not allowed", "text/plain");
    if (p === "/" || p === "/invite") return serveFile(res, "index.html");
    if (/^\/[a-z0-9._-]+$/i.test(p)) return serveFile(res, p.slice(1));
    return send(res, 404, "not found", "text/plain");
  }

  const server = createServer((req, res) => {
    route(req, res).catch((err) => {
      if (res.headersSent) { res.destroy(); return; }
      if (err instanceof WebError) return json(res, err.status, { error: err.message });
      log(`error ${req.method} ${(req.url || "").split("?")[0]}: ${(err as Error).stack || err}`);
      json(res, 500, { error: "Something went wrong on the server." });
    });
  });
  server.requestTimeout = 120_000;

  return { server, store, instar, mcg, createInvite, createToken, close: () => { mcg.stop(); server.close(); } };
}

// The same order of preference the program uses for its version.
export function readVersion(packageJson: string): string {
  try { return String(JSON.parse(readFileSync(packageJson, "utf8")).version); } catch { return "unknown"; }
}

