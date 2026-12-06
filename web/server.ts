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
//   /.well-known/oauth-*, /register, /authorize, /token
//                         Sign in with Instar for AI apps such as a claude.ai connector (OAuth, web/oauth.ts)
//   /sso/unlinked         the hub's notice (127.0.0.1 + signed only)
//   /healthz              "ok"
//
// Who may do what lives in web/core.ts; this file is only HTTP, cookies,
// tokens and limits.

import { createHash, randomBytes } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, resolve, sep } from "node:path";
import { atLeast, callWebTool, createInstar, handleWebRpc, isRole, WebError, type Actor, type AiLevel, type Person, type Role, type ServerOps, type State, type Token } from "./core.ts";
import { b64u, createMcg, type McgOptions } from "./mcg.ts";
import { createStore } from "./store.ts";
import { aiPage } from "./aidoor.ts";
import { createOAuth } from "./oauth.ts";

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
// Give your AI access (2026-12-06): a pairing code works once, for this many minutes; a full-access sign-in may make
// this many calls an hour; one person may hold this many open codes and this many working AI sign-ins.
export const PAIR_MINUTES = 10;
export const AI_FULL_CALLS_PER_HOUR = 600;
const MAX_OPEN_CODES = 10;
const MAX_SIGNINS = 25;
const PAIR_PREFIX = "instar_pair_";
const END_DAYS = [1, 7, 30, 90, 365];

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

// Where to go after sign-in: only a path on this site. Browsers drop tabs and line breaks and read a backslash as "/",
// so any control character or backslash is refused, and the address must still be on this site once resolved (review 2026-12-06).
export function safeNext(raw: string | null): string {
  const n = raw || "/";
  if (!n.startsWith("/") || n.startsWith("//") || /[\u0000-\u001f\u007f\\]/.test(n)) return "/";
  try {
    const u = new URL(n, "https://instar.invalid");
    return u.origin === "https://instar.invalid" ? u.pathname + u.search + u.hash : "/";
  } catch { return "/"; }
}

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

  // A clear 401 for an AI: no key, a wrong key, a pairing code sent as a key, a switched-off or ended sign-in
  // (guide walk and Give your AI access, 2026-12-06). Tells apart only what the sender already holds.
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  function noAiKey(req: IncomingMessage): string {
    const m = String(req.headers.authorization || "").match(/^Bearer\s+(\S+)$/i);
    if (!m) return "An Instar AI key is required (Authorization: Bearer ...). See /llms.txt";
    if (m[1].startsWith(PAIR_PREFIX)) return "That is a one-time pairing code, not a sign-in. Trade it first: POST {\"code\": \"...\", \"name\": \"<your name>\"} to /ai/pair, then use the key it gives you. See /llms.txt";
    const t = store.load().tokens.find((x) => x.hash === sha256(m[1]) && x.kind === "ai");
    if (t?.revoked) return `This Instar AI sign-in "${t.name}" was switched off${t.revokedAt ? ` on ${day(t.revokedAt)}` : ""}. Ask the person who gave you access for a new code (Settings, Give your AI access).`;
    if (t?.expiresAt && t.expiresAt <= Date.now()) return `This Instar AI sign-in "${t.name}" ended on ${day(t.expiresAt)}. Ask the person who gave you access for a new code (Settings, Give your AI access).`;
    if (t?.accessUntil && t.accessUntil <= Date.now()) return "This access key ran out. The app gets a new one with its refresh key at /token.";
    if (t) return `The person who gave this AI sign-in "${t.name}" is no longer on Instar's list, so it stopped working.`;
    return "This Instar AI key is not known. Check that all of it was copied, or ask for a new code (Settings, Give your AI access). See /llms.txt";
  }
  function tokenFrom(req: IncomingMessage, kind: "ai" | "sync") {
    const m = String(req.headers.authorization || "").match(/^Bearer\s+(\S+)$/i);
    if (!m) return null;
    const s = store.load();
    const hash = sha256(m[1]);
    const token = s.tokens.find((t) => t.hash === hash && t.kind === kind && !t.revoked);
    if (!token) return null;
    if (token.expiresAt && token.expiresAt <= Date.now()) return null;
    if (token.accessUntil && token.accessUntil <= Date.now()) return null;   // a connected app's access key, refreshed at /token
    if (token.personId && !s.people.some((x) => x.id === token.personId && !x.removed)) return null;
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

  function createInvite(by: string, name: unknown, role: unknown, days: unknown, actor: Actor | null = null) {
    const cleanName = String(name ?? "").replace(/[\u0000-\u001f]/g, "").trim().slice(0, 60);
    if (!cleanName) throw new WebError("Give the person a name (it is how they show up in the book's log).");
    if (!isRole(role)) throw new WebError("role must be owner, editor or reader.");
    const d = Math.min(30, Math.max(1, Number(days) || 7));
    const code = b64u(randomBytes(18));
    instar.mutate((s) => {
      s.invites.push({ codeHash: sha256(code), role, name: cleanName, createdBy: by, createdAt: Date.now(), expiresAt: Date.now() + d * DAY, usedBy: null, usedAt: null });
      instar.log(s, actor ?? (by === "command line" ? null : { id: by, name: by, role: "owner", kind: "person" }), "invited", `${cleanName} as ${role} (link valid ${d} days)`);
    });
    return { link: `${publicUrl}/invite#${code}`, name: cleanName, role, days: d };
  }

  // requests: only for kind "ai", and only when the owner ticks it (default off).
  // kind "ai-read" (AI door, 2026-12-06): a read-only ai key that reads as readAs (reader by default) and changes nothing.
  function createToken(by: string, name: unknown, kindIn: unknown, requests: unknown = false, readAs: unknown = "reader") {
    const cleanName = String(name ?? "").replace(/[\u0000-\u001f]/g, "").trim().slice(0, 40);
    if (!cleanName) throw new WebError("Name the key (who will use it, e.g. Sam's Claude, Author's PC sync).");
    if (kindIn !== "ai" && kindIn !== "sync" && kindIn !== "ai-read") throw new WebError("kind must be ai, ai-read or sync.");
    if (requests === true && kindIn !== "ai") throw new WebError("Only a full AI key can handle access requests.");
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

  // ---- Give your AI access (2026-12-06) --------------------------------------------------------
  // A person makes a one-time pairing code in Settings. The AI trades it once at POST /ai/pair for its own lasting
  // sign-in (a Token with level and personId). Each sign-in is listed by name with level, end date, log and an off switch.

  const cleanLabel = (v: unknown, max: number) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max);
  const isLevel = (v: unknown): v is AiLevel => v === "full" || v === "read";

  function makePairing(person: Person, input: { label?: unknown; level?: unknown; days?: unknown }, by: Person = person) {
    const level: AiLevel = input.level == null || input.level === "" ? "full" : isLevel(input.level) ? input.level : (() => { throw new WebError("level must be full or read."); })();
    const days = input.days == null || input.days === "" || input.days === "never" ? null : Number(input.days);
    if (days !== null && !END_DAYS.includes(days)) throw new WebError(`days must be one of ${END_DAYS.join(", ")} or never.`);
    const label = cleanLabel(input.label, 40) || "My AI";
    const code = newSecret(PAIR_PREFIX);
    const pairing = instar.mutate((s) => {
      s.pairings = s.pairings.filter((x) => Date.now() - x.createdAt < 30 * DAY);   // used and old codes are forgotten after 30 days
      if (s.pairings.filter((x) => x.personId === person.id && !x.usedAt && !x.cancelled && x.expiresAt > Date.now()).length >= MAX_OPEN_CODES) {
        throw new WebError(`You already have ${MAX_OPEN_CODES} codes waiting. Cancel one or let them run out (${PAIR_MINUTES} minutes).`, 429);
      }
      if (s.tokens.filter((t) => t.personId === person.id && !t.revoked && !(t.expiresAt && t.expiresAt <= Date.now())).length >= MAX_SIGNINS) {
        throw new WebError(`You already have ${MAX_SIGNINS} AI sign-ins working. Switch one off first.`, 429);
      }
      const p = { id: newId(), codeHash: sha256(code), label, level, personId: person.id, personName: person.name, days, createdAt: Date.now(), expiresAt: Date.now() + PAIR_MINUTES * 60_000, usedAt: null, tokenId: null };
      s.pairings.push(p);
      instar.log(s, actorOf(by), "made an AI pairing code", `"${label}"${by.id !== person.id ? ` for ${person.name}` : ""}, ${level === "full" ? "full access" : "read only"}, ${days ? `sign-in lasts ${days} days` : "sign-in lasts until switched off"}`);
      return p;
    });
    return { id: pairing.id, code, label, level, days, expiresAt: pairing.expiresAt, pairUrl: `${publicUrl}/ai/pair`, guide: `${publicUrl}/llms.txt` };
  }

  // The AI trades its code once. Every refusal says why, in words an AI can pass on.
  function redeemPairing(codeIn: unknown, nameIn: unknown) {
    const code = String(codeIn ?? "").trim();
    if (!code) throw new WebError("Send the pairing code as {\"code\": \"instar_pair_...\"}.");
    return instar.mutate((s) => {
      const p = s.pairings.find((x) => x.codeHash === sha256(code));
      if (!p) throw new WebError("That pairing code is not known. Check that all of it was copied, or ask for a new one (Settings, Give your AI access).", 404);
      if (p.cancelled) throw new WebError("That pairing code was cancelled. Ask for a new one.", 410);
      if (p.usedAt) throw new WebError("That pairing code was already used. A code works once. If you lost the key it gave, ask for a new code.", 410);
      if (p.expiresAt <= Date.now()) throw new WebError(`That pairing code ran out (codes last ${PAIR_MINUTES} minutes). Ask for a new one.`, 410);
      const person = s.people.find((x) => x.id === p.personId && !x.removed);
      if (!person) throw new WebError("The person who made this code is no longer on Instar's list.", 410);
      const name = cleanLabel(nameIn, 40) || p.label;
      const secret = newSecret("instar_ai_");
      const token: Token = {
        id: newId(), name, kind: "ai", hash: sha256(secret), createdBy: person.name, createdAt: Date.now(), lastUsedAt: null,
        level: p.level, personId: person.id, expiresAt: p.days ? Date.now() + p.days * DAY : null, label: p.label
      };
      s.tokens.push(token);
      p.usedAt = Date.now(); p.tokenId = token.id;
      instar.log(s, { id: `ai:${token.id}`, name: `AI: ${name}`, role: person.role, kind: "ai" }, "signed in for the first time", `with ${person.name}'s pairing code "${p.label}", ${p.level === "full" ? "full access" : "read only"}`);
      return {
        key: secret, name, level: p.level, role: person.role, for: person.name,
        expiresAt: token.expiresAt ? new Date(token.expiresAt).toISOString() : null,
        how: `Keep this key safe; it is shown only now. Send it as the header "Authorization: Bearer <key>". MCP: POST JSON-RPC to ${publicUrl}/mcp. Plain HTTP: GET ${publicUrl}/ai/index.md to read, POST {"tool": "...", "arguments": {...}} to ${publicUrl}/ai/call to act. Call the status tool first.`
      };
    });
  }

  // GET /ai/pair: how to trade a code, for an AI that looks before it posts.
  const pairHelp = () => [
    "# Trade an Instar pairing code for your own sign-in", "",
    `A person gave you a one-time code that starts with ${PAIR_PREFIX}. It works once, for ${PAIR_MINUTES} minutes.`, "",
    "POST this JSON to this address:", "",
    "```", `POST ${publicUrl}/ai/pair`, "content-type: application/json", "", `{"code": "${PAIR_PREFIX}...", "name": "Claude on MCG"}`, "```", "",
    "The answer is JSON. Your key is in the field `key` (it starts with instar_ai_). It is shown once. Keep it, and send it as the header Authorization: Bearer <key> from then on, never in the address.",
    "The other fields are name, level (full or read), role, for (your person), expiresAt (null means until switched off) and how.", "",
    "Refusals are JSON {\"error\": \"...\"}. 400 the body is not JSON or has no code. 404 the code is not known. 410 the code was cancelled, already used, ran out or its person was removed. 429 ten refused tries from here in 15 minutes (a wrong, used, run-out or missing code all count), wait 15 minutes.", "",
    `Then call the status tool (MCP at ${publicUrl}/mcp, or POST {"tool": "status"} to ${publicUrl}/ai/call). Full details at ${publicUrl}/llms.txt`, "",
    `An app that adds MCP connectors with sign-in (claude.ai, the Claude apps) needs no code. Add ${publicUrl}/mcp as a custom connector instead.`, ""
  ].join("\n");

  // What a person sees in Settings: their own AI sign-ins and open codes (the author sees everyone's).
  function signinView(t: Token, s: State) {
    const person = t.personId ? s.people.find((x) => x.id === t.personId) : null;
    const state = t.revoked ? "switched off" : t.expiresAt && t.expiresAt <= Date.now() ? "ended" : person?.removed ? "person removed" : "working";
    return {
      id: t.id, name: t.name, label: t.label ?? null,
      level: t.level ?? (t.read ? "read" : "full"), role: person?.role ?? (t.read ?? "editor"), for: person?.name ?? t.createdBy,
      createdAt: t.createdAt, lastUsedAt: t.lastUsedAt, expiresAt: t.expiresAt ?? null, state, revokedAt: t.revokedAt ?? null, revokedBy: t.revokedBy ?? null,
      oldKey: !t.level
    };
  }
  const mayManage = (person: Person, t: Token) => person.role === "owner" || t.personId === person.id;
  function aiAccessView(person: Person) {
    const s = store.load();
    const mine = (t: Token) => t.kind === "ai" && (t.personId === person.id || (person.role === "owner" && !!t));
    return {
      levels: { full: "Full access: the AI may do what you may do on these pages.", read: "Read only: the AI may read, and change nothing." },
      codeMinutes: PAIR_MINUTES, endDays: END_DAYS,
      signins: s.tokens.filter(mine).filter((t) => !t.revoked || (t.revokedAt && Date.now() - t.revokedAt < 30 * DAY)).sort((a, b) => b.createdAt - a.createdAt).map((t) => signinView(t, s)),
      codes: s.pairings.filter((p) => (p.personId === person.id || person.role === "owner") && !p.usedAt && !p.cancelled && p.expiresAt > Date.now())
        .map((p) => ({ id: p.id, label: p.label, level: p.level, for: p.personName, expiresAt: p.expiresAt, days: p.days }))
    };
  }
  function switchOff(person: Person, tokenId: string) {
    return instar.mutate((s) => {
      const t = s.tokens.find((x) => x.id === tokenId && x.kind === "ai");
      if (!t || !mayManage(person, t)) throw new WebError("No such AI sign-in.", 404);
      if (!t.revoked) {
        t.revoked = true; t.revokedAt = Date.now(); t.revokedBy = person.name;
        s.locks = s.locks.filter((l) => l.holderId !== `ai:${t.id}`);
        instar.log(s, actorOf(person), "switched off an AI sign-in", `"${t.name}"`);
      }
      return signinView(t, s);
    });
  }
  function aiLog(person: Person, tokenId: string) {
    const s = store.load();
    const t = s.tokens.find((x) => x.id === tokenId && x.kind === "ai");
    if (!t || !mayManage(person, t)) throw new WebError("No such AI sign-in.", 404);
    const id = `ai:${t.id}`, who = `AI: ${t.name}`;
    // Older log lines (before actorId) are matched by name, but only for older keys with no person of their own,
    // which only the author manages: a paired sign-in never sees old lines of a key with the same name (review 2026-12-06).
    return s.log.filter((e) => e.actorId === id || (!t.personId && !e.actorId && e.who === who)).slice(-300).reverse();
  }

  // ---- what a full-access AI may do that lives in this file: people, invitations, the log --------------
  const ownerOnly = (a: Actor) => { if (a.role !== "owner") throw new WebError("Only the author can do that.", 403); };
  const serverOps: ServerOps = {
    list_people: (a) => {
      ownerOnly(a);
      const s = store.load();
      return {
        people: s.people.filter((x) => !x.removed).map((x) => ({ id: x.id, name: x.name, role: x.role, linked: !!x.sub, lastSeenAt: x.lastSeenAt ? new Date(x.lastSeenAt).toISOString() : null })),
        invites: s.invites.filter((i) => !i.usedBy && i.expiresAt > Date.now()).map((i) => ({ id: i.codeHash.slice(0, 12), name: i.name, role: i.role, expiresAt: new Date(i.expiresAt).toISOString() })),
        waitingRequests: s.requests.filter((r) => r.status === "waiting").length
      };
    },
    invite_person: (a, args) => {
      ownerOnly(a);
      if (args.role !== "reader" && args.role !== "editor") throw new WebError("An AI invites readers and editors only; only the author makes an owner.", 403);
      return createInvite(a.name, args.name, args.role, args.days, a);
    },
    change_person: (a, args) => {
      ownerOnly(a);
      return instar.mutate((s) => {
        const target = s.people.find((x) => x.id === String(args.id) && !x.removed);
        if (!target) throw new WebError("No such person.", 404);
        if (target.role === "owner") throw new WebError("An AI cannot change or remove an owner.", 403);
        if (args.remove === true) {
          target.removed = true;
          s.sessions = s.sessions.filter((x) => x.personId !== target.id);
          s.locks = s.locks.filter((l) => l.holderId !== target.id);
          instar.log(s, a, "removed", `${target.name} (was ${target.role})`);
        } else if (args.role === "reader" || args.role === "editor") {
          const was = target.role;
          target.role = args.role;
          instar.log(s, a, "changed access", `${target.name} is now ${target.role} (was ${was})`);
        } else throw new WebError("Say role (reader or editor) or remove: true.");
        return { ok: true, id: target.id, name: target.name, role: target.role, removed: target.removed === true };
      });
    },
    cancel_invite: (a, args) => {
      ownerOnly(a);
      const prefix = String(args.id ?? "");
      if (!/^[a-f0-9]{12}$/.test(prefix)) throw new WebError("id must be the 12-letter id list_people gives.");
      return instar.mutate((s) => {
        const gone = s.invites.filter((i) => i.codeHash.startsWith(prefix) && !i.usedBy);
        s.invites = s.invites.filter((i) => !gone.includes(i));
        for (const i of gone) instar.log(s, a, "cancelled an invitation", `${i.name} (${i.role})`);
        return { cancelled: gone.length };
      });
    },
    read_log: (a, args) => {
      ownerOnly(a);
      const n = Math.min(500, Math.max(1, Number(args.limit) || 100));
      return store.load().log.slice(-n).reverse().map((e) => ({ ...e, at: new Date(e.at).toISOString() }));
    }
  };

  // Reads per ai key per hour, in memory (a restart starts the count again).
  const reads = new Map<string, { n: number; at: number }>();
  function tooManyReads(tokenId: string, max = AI_READS_PER_HOUR): boolean {
    const r = reads.get(tokenId);
    if (!r || Date.now() - r.at > 3600_000) { reads.set(tokenId, { n: 1, at: Date.now() }); return false; }
    r.n++;
    return r.n > max;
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
  // A paired sign-in borrows its person's role as it is now: never more than they have, and less if they lose some.
  const aiActor = (token: Token): Actor => {
    if (token.level && token.personId) {
      const person = store.load().people.find((x) => x.id === token.personId && !x.removed);
      const role: Role = person ? person.role : "reader";
      return token.level === "read"
        ? { id: `ai:${token.id}`, name: `AI: ${token.name}`, role, kind: "ai", readOnly: true }
        : { id: `ai:${token.id}`, name: `AI: ${token.name}`, role, kind: "ai", full: true, mayHandleRequests: role === "owner" };
    }
    return token.read
      ? { id: `ai:${token.id}`, name: `AI: ${token.name}`, role: token.read, kind: "ai", readOnly: true }
      : { id: `ai:${token.id}`, name: `AI: ${token.name}`, role: "editor", kind: "ai", mayHandleRequests: token.requests === true };
  };
  const callsPerHour = (actor: Actor) => actor.full ? AI_FULL_CALLS_PER_HOUR : AI_READS_PER_HOUR;

  // ---- Sign in with Instar for AI apps (OAuth on /mcp, 2026-12-06) ----------------------------
  const oauth = createOAuth({
    publicUrl, load: store.load, mutate: instar.mutate, person: personFromSession,
    logLine: (s, who, what, detail) => instar.log(s, who, what, detail),
    newId, newSecret, maxSignins: MAX_SIGNINS,
    send: (res, status, body, type, extra) => send(res, status, body, type, extra),
    json: (res, status, v, extra) => json(res, status, v, extra),
    readBody, sameOrigin, limited, strike
  });
  function keyRanOut(req: IncomingMessage): boolean {
    const m = String(req.headers.authorization || "").match(/^Bearer\s+(\S+)$/i);
    if (!m) return true;
    const t = store.load().tokens.find((x) => x.hash === sha256(m[1]) && x.kind === "ai");
    return !!t && !t.revoked && !!t.accessUntil && t.accessUntil <= Date.now();
  }
  // What an app with no key or a used-up key is told, so it can start the sign-in by itself.
  const aiChallenge = (req: IncomingMessage) => ({ "www-authenticate": /^Bearer\s+\S/i.test(String(req.headers.authorization || "")) ? `${oauth.challenge()}, error="invalid_token"` : oauth.challenge() });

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

    // ---- Sign in with Instar for AI apps (OAuth, 2026-12-06) ----
    if (p.startsWith("/.well-known/oauth-protected-resource")) return json(res, 200, oauth.prMeta(), { "access-control-allow-origin": "*" });
    if (p.startsWith("/.well-known/oauth-authorization-server")) return json(res, 200, oauth.asMeta(), { "access-control-allow-origin": "*" });
    if (p === "/register") {
      if (method !== "POST") return json(res, 405, { error: "POST client metadata as JSON (RFC 7591)." }, { allow: "POST" });
      return oauth.register(req, res);
    }
    if (p === "/authorize") {
      if (method === "GET") return oauth.authorizeGet(req, res, url);
      if (method === "POST") return oauth.authorizePost(req, res);
      return json(res, 405, { error: "GET or POST" }, { allow: "GET, POST" });
    }
    if (p === "/token") {
      if (method !== "POST") return json(res, 405, { error: "POST a form to /token." }, { allow: "POST" });
      return oauth.token(req, res);
    }

    // ---- the AI door over HTTPS ----
    if (p === "/mcp") {
      if (method !== "POST") return json(res, 405, { error: "POST JSON-RPC to /mcp" }, { allow: "POST" });
      if (limited(req, "token", 20)) return json(res, 429, { error: "Too many bad keys. Wait 15 minutes." });
      const token = tokenFrom(req, "ai");
      // An app with no key (the first look before it signs in) or with a known access key that only ran out is not
      // guessing, so it is not counted: claude.ai connectors share outgoing addresses (review 2026-12-06).
      if (!token) { if (!keyRanOut(req)) strike(req, "token"); return json(res, 401, { error: noAiKey(req) }, aiChallenge(req)); }
      const actor = aiActor(token);
      const raw = await readBody(req, 2_000_000);
      if (raw == null) return json(res, 413, { error: "too big" });
      let msg: unknown;
      try { msg = JSON.parse(raw); } catch { return json(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }); }
      // Read-only keys and paired sign-ins are counted per hour; the old full keys work as before (2026-12-06 review).
      if (actor.readOnly || actor.full) {
        const calls = toolCalls(msg);
        for (let i = 0; i < calls.length; i++) if (tooManyReads(token.id, callsPerHour(actor))) return json(res, 429, { error: `More than ${callsPerHour(actor)} calls this hour with this sign-in. Wait a while.` });
      }
      // A read is logged only after it worked, and the line is built from what was read, never from the caller's arguments (2026-12-06 review round 2).
      // Changes are logged by web/core.ts itself, under this sign-in's name and id.
      const answer = (m: unknown) => {
        const out = handleWebRpc(instar, actor, (m && typeof m === "object" ? m : {}) as Record<string, never>, opts.version, serverOps);
        if ((actor.readOnly || actor.full) && toolCalls(m).length) logToolRead(actor, toolCalls(m)[0], out);
        return out;
      };
      if (Array.isArray(msg)) {
        const out = msg.map(answer).filter(Boolean);
        return out.length ? json(res, 200, out) : send(res, 202, "");
      }
      const out = answer(msg);
      return out ? json(res, 200, out) : send(res, 202, "");
    }

    // ---- Give your AI access: the AI trades its one-time pairing code for its own sign-in (2026-12-06) ----
    if (p === "/ai/pair") {
      if (method === "GET") return send(res, 200, pairHelp(), "text/markdown; charset=utf-8");
      if (method !== "POST") return json(res, 405, { error: "POST {\"code\": \"...\", \"name\": \"...\"} to /ai/pair" }, { allow: "GET, POST" });
      if (limited(req, "pair", 10)) return json(res, 429, { error: "Too many refused pairing tries from here. Wait 15 minutes." });
      const raw = await readBody(req, 10_000);
      const sendJson = { error: "Send JSON: {\"code\": \"instar_pair_...\", \"name\": \"<your name>\"}" };
      let body: { code?: unknown; name?: unknown } = {};
      try { body = JSON.parse(raw || "{}"); } catch { return json(res, 400, sendJson); }
      if (!body || typeof body !== "object" || Array.isArray(body)) return json(res, 400, sendJson);
      try { return json(res, 200, redeemPairing(body.code, body.name)); }
      catch (err) { strike(req, "pair"); throw err; }
    }

    // ---- the same tools as /mcp, as plain JSON, for an AI with no MCP client (2026-12-06) ----
    if (p === "/ai/call") {
      if (method !== "POST") return json(res, 405, { error: "POST {\"tool\": \"status\", \"arguments\": {}} to /ai/call" }, { allow: "POST" });
      if (limited(req, "token", 20)) return json(res, 429, { error: "Too many bad keys. Wait 15 minutes." });
      const token = tokenFrom(req, "ai");
      if (!token) { strike(req, "token"); return json(res, 401, { error: noAiKey(req) }, { "www-authenticate": "Bearer" }); }
      const actor = aiActor(token);
      if (tooManyReads(token.id, callsPerHour(actor))) return json(res, 429, { error: `More than ${callsPerHour(actor)} calls this hour with this sign-in. Wait a while.` });
      const raw = await readBody(req, 2_000_000);
      if (raw == null) return json(res, 413, { error: "too big" });
      let body: { tool?: unknown; arguments?: unknown } = {};
      try { body = JSON.parse(raw || "{}"); } catch { return json(res, 400, { error: "Send JSON: {\"tool\": \"...\", \"arguments\": {...}}" }); }
      const name = typeof body.tool === "string" ? body.tool : "";
      const args = (body.arguments && typeof body.arguments === "object" ? body.arguments : {}) as Record<string, unknown>;
      const out = callWebTool(instar, actor, name, args, serverOps);
      logToolRead(actor, { params: { name, arguments: args } }, { result: out });
      const text = out.content[0]?.text ?? "";
      if (out.isError) return json(res, 400, { error: text });
      let value: unknown = text;
      try { value = JSON.parse(text); } catch { /* plain text */ }
      return json(res, 200, { tool: name, result: value });
    }

    // ---- the AI door as plain Markdown or JSON (AI door, 2026-12-06) ----
    if (p === "/ai" || p.startsWith("/ai/")) {
      if (method !== "GET" && method !== "HEAD") return json(res, 405, { error: "GET only. The AI door is read only." }, { allow: "GET, HEAD" });
      if (limited(req, "token", 20)) return json(res, 429, { error: "Too many bad keys. Wait 15 minutes." });
      const token = tokenFrom(req, "ai");
      if (!token) { strike(req, "token"); return json(res, 401, { error: noAiKey(req) }, { "www-authenticate": "Bearer" }); }
      const actor = aiActor(token);
      if (method === "GET" && tooManyReads(token.id, callsPerHour(actor))) return json(res, 429, { error: `More than ${callsPerHour(actor)} calls this hour with this sign-in. Wait a while.` });
      const page = aiPage(instar, actor, p, url.searchParams, publicUrl);
      if (page.read && method === "GET") logRead(actor, page.read);
      return send(res, page.status, page.body, page.type === "md" ? "text/markdown; charset=utf-8" : "application/json; charset=utf-8");
    }

    // ---- the author's PC sends the book up ----
    if (p.startsWith("/api/sync")) {
      if (limited(req, "token", 20)) return json(res, 429, { error: "Too many bad keys. Wait 15 minutes." });
      const token = tokenFrom(req, "sync");
      if (!token) { strike(req, "token"); return json(res, 401, { error: "A sync key is required." }); }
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
      const next = safeNext(url.searchParams.get("next"));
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

      // ---- Settings, Give your AI access (2026-12-06): any signed-in person, for their own AIs (the author sees all) ----
      if (p === "/api/ai-access" && method === "GET") return json(res, 200, aiAccessView(person));
      if (p === "/api/ai-access/codes" && method === "POST") {
        if (limited(req, "paircode", 30)) return json(res, 429, { error: "That is a lot of codes. Wait 15 minutes." });
        strike(req, "paircode");
        return json(res, 200, makePairing(person, await readJson(req, 10_000)));
      }
      if ((m = p.match(/^\/api\/ai-access\/codes\/([A-Za-z0-9_-]+)\/cancel$/)) && method === "POST") {
        const codeId = m[1];
        return json(res, 200, instar.mutate((s) => {
          const c = s.pairings.find((x) => x.id === codeId && (x.personId === person.id || person.role === "owner"));
          if (!c) throw new WebError("No such code.", 404);
          if (!c.usedAt && !c.cancelled) { c.cancelled = true; instar.log(s, actor, "cancelled an AI pairing code", `"${c.label}"`); }
          return { ok: true };
        }));
      }
      if ((m = p.match(/^\/api\/ai-access\/([A-Za-z0-9_-]+)\/switch-off$/)) && method === "POST") return json(res, 200, switchOff(person, m[1]));
      // Regenerate: switch the old sign-in off and make a new code with the same name, level and length.
      if ((m = p.match(/^\/api\/ai-access\/([A-Za-z0-9_-]+)\/new-code$/)) && method === "POST") {
        const t = store.load().tokens.find((x) => x.id === m![1] && x.kind === "ai");
        if (!t || !mayManage(person, t)) throw new WebError("No such AI sign-in.", 404);
        // An older key (made on People, no person of its own) comes back read only: the new code would otherwise borrow the
        // presser's own role, more than the old key had (review 2026-12-06). The code is made before the old sign-in is
        // switched off, so a refused code (limits) leaves the old one working.
        const level: AiLevel = t.personId ? t.level ?? (t.read ? "read" : "full") : "read";
        const days = t.expiresAt ? END_DAYS.find((d) => Math.abs(t.expiresAt! - t.createdAt - d * DAY) < DAY) ?? null : null;
        const owner = t.personId ? store.load().people.find((x) => x.id === t.personId && !x.removed) : null;
        if (t.personId && !owner) throw new WebError("The person this AI worked for is no longer on Instar's list, so it gets no new code.", 410);
        const made = makePairing(owner ?? person, { label: t.name, level, days }, person);
        switchOff(person, t.id);
        return json(res, 200, made);
      }
      if ((m = p.match(/^\/api\/ai-access\/([A-Za-z0-9_-]+)\/log$/)) && method === "GET") return json(res, 200, aiLog(person, m[1]));

      // ---- the author's page: people, invitations, tokens, log ----
      if (p === "/api/log") { owner(); return json(res, 200, store.load().log.slice(-500).reverse()); }
      if (p === "/api/people" && method === "GET") {
        owner();
        const s = store.load();
        return json(res, 200, {
          people: s.people.filter((x) => !x.removed).map((x) => ({ id: x.id, name: x.name, role: x.role, linked: !!x.sub, createdAt: x.createdAt, lastSeenAt: x.lastSeenAt })),
          invites: s.invites.filter((i) => !i.usedBy && i.expiresAt > Date.now()).map((i) => ({ id: i.codeHash.slice(0, 12), name: i.name, role: i.role, expiresAt: i.expiresAt })),
          tokens: s.tokens.filter((t) => !t.revoked).map((t) => ({ id: t.id, name: t.name, kind: t.kind, read: t.read ?? (t.level === "read" ? "paired" : null), level: t.level ?? null, requests: t.requests === true, createdAt: t.createdAt, lastUsedAt: t.lastUsedAt })),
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
          if (!t) throw new WebError("No such key.", 404);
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

