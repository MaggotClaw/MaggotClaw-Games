// Sign in with Instar for AI apps (OAuth 2.1 on /mcp, 2026-12-06). Lets a person add Instar as a custom
// connector in claude.ai (or any MCP client that does OAuth): the app registers itself (RFC 7591), sends the
// person to /authorize, the person, signed in to Instar, picks Full access or Read only and presses Allow,
// and the app trades the code (PKCE S256 only) for an access key and a refresh key at /token.
// Every grant is one AI sign-in in Settings, Give your AI access, with its name, level, log and off switch,
// exactly like a paired one. Refreshing swaps the keys of that same sign-in, so the list does not grow.
//
// Plain node:http like web/server.ts, no packages. Ideas from the MCP authorization spec (2025-06-18),
// RFC 8414, RFC 9728, RFC 7591 and RFC 7636; no code borrowed.

import { createHash, randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Actor, AiLevel, OAuthClient, Person, State, Token } from "./core.ts";

export const OAUTH_CODE_MINUTES = 5;
export const OAUTH_ACCESS_HOURS = 24;
export const MAX_OAUTH_CLIENTS = 500;


const b64u = (b: Buffer) => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const s256 = (verifier: string) => b64u(createHash("sha256").update(verifier).digest());
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

// A redirect address must be https, or http on this computer (desktop apps listen on a loopback port).
export function okRedirect(u: string): boolean {
  try {
    const x = new URL(u);
    if (x.hash) return false;
    if (x.protocol === "https:") return true;
    return x.protocol === "http:" && (x.hostname === "127.0.0.1" || x.hostname === "localhost" || x.hostname === "[::1]");
  } catch { return false; }
}

export interface OAuthDeps {
  publicUrl: string;
  load: () => State;
  mutate: <T>(fn: (s: State) => T) => T;
  person: (req: IncomingMessage) => Person | null;
  logLine: (s: State, who: Actor, what: string, detail: string) => void;
  newId: () => string;
  newSecret: (prefix: string) => string;
  maxSignins: number;
  send: (res: ServerResponse, status: number, body: string, type?: string, extra?: Record<string, string>) => void;
  json: (res: ServerResponse, status: number, v: unknown, extra?: Record<string, string>) => void;
  readBody: (req: IncomingMessage, limit: number) => Promise<string | null>;
  sameOrigin: (req: IncomingMessage) => boolean;
  limited: (req: IncomingMessage, bucket: string, max: number) => boolean;
  strike: (req: IncomingMessage, bucket: string) => void;
}

export function createOAuth(d: OAuthDeps) {
  const base = d.publicUrl;
  const resource = `${base}/mcp`;

  const asMeta = () => ({
    issuer: base,
    authorization_endpoint: `${base}/authorize`,
    token_endpoint: `${base}/token`,
    registration_endpoint: `${base}/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: ["instar"],
    service_documentation: `${base}/llms.txt`
  });
  const prMeta = () => ({ resource, authorization_servers: [base], bearer_methods_supported: ["header"], scopes_supported: ["instar"], resource_name: "Instar" });
  // RFC 9728: the metadata for /mcp lives at the well-known address with the resource path after it.
  const challenge = () => `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`;
  // RFC 8707: the only resource keys are for is /mcp (the site address is taken as the same thing).
  const okResource = (r: string | null) => !r || r.replace(/\/$/, "") === resource || r.replace(/\/$/, "") === base;

  const oauthError = (res: ServerResponse, status: number, error: string, description: string) =>
    d.json(res, status, { error, error_description: description });

  // ---- POST /register (RFC 7591), open to any app; the person still has to press Allow ----
  async function register(req: IncomingMessage, res: ServerResponse) {
    if (d.limited(req, "oauth-register", 30)) return oauthError(res, 429, "slow_down", "Too many registrations from here. Wait 15 minutes.");
    const raw = await d.readBody(req, 20_000);
    let body: Record<string, unknown> = {};
    try { const v = JSON.parse(raw || "{}"); if (v && typeof v === "object" && !Array.isArray(v)) body = v; else throw new Error("not an object"); }
    catch { d.strike(req, "oauth-register"); return oauthError(res, 400, "invalid_client_metadata", "Send JSON."); }
    const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris.map(String).slice(0, 10) : [];
    if (!uris.length || !uris.every(okRedirect)) { d.strike(req, "oauth-register"); return oauthError(res, 400, "invalid_redirect_uri", "redirect_uris must be https addresses, or http on 127.0.0.1 or localhost."); }
    const auth = body.token_endpoint_auth_method;
    if (auth != null && auth !== "none") return oauthError(res, 400, "invalid_client_metadata", "Only public clients (token_endpoint_auth_method none, with PKCE) are taken.");
    const name = String(body.client_name ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 60) || "an AI app";
    // every registration counts, good or bad: at most 30 from one place in 15 minutes (review 2026-12-06)
    d.strike(req, "oauth-register");
    const client: OAuthClient = { id: `instar_app_${b64u(randomBytes(12))}`, name, redirectUris: uris, createdAt: Date.now(), lastUsedAt: null };
    d.mutate((s) => {
      const list = s.oauthClients;
      list.push(client);
      // forget the oldest apps that never signed anyone in, past the cap
      while (list.length > MAX_OAUTH_CLIENTS) {
        const i = list.findIndex((c) => !c.lastUsedAt);
        list.splice(i >= 0 ? i : 0, 1);
      }
    });
    return d.json(res, 201, {
      client_id: client.id, client_id_issued_at: Math.floor(client.createdAt / 1000), client_name: name,
      redirect_uris: uris, grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none"
    });
  }

  // ---- GET /authorize shows the Allow page; POST /authorize is the person's answer ----
  function checkAsk(q: URLSearchParams): { client: OAuthClient; redirectUri: string; state: string; challenge: string; res: string | null } | string {
    const client = d.load().oauthClients.find((c) => c.id === q.get("client_id"));
    if (!client) return "This app is not known to Instar. Remove the connector and add it again.";
    const redirectUri = q.get("redirect_uri") || (client.redirectUris.length === 1 ? client.redirectUris[0] : "");
    if (!client.redirectUris.includes(redirectUri)) return "This app asked to send you back to an address it did not register.";
    return { client, redirectUri, state: q.get("state") || "", challenge: q.get("code_challenge") || "", res: q.get("resource") };
  }
  const back = (to: string, params: Record<string, string>) => {
    const u = new URL(to);
    for (const [k, v] of Object.entries(params)) if (v) u.searchParams.set(k, v);
    return u.toString();
  };
  const go = (res: ServerResponse, to: string) => { res.writeHead(302, { location: to, "cache-control": "no-store" }); res.end(); };

  function page(title: string, inner: string) {
    return `<!doctype html><html lang="en" data-mc-app="instar-web" data-mc-default="dark"><head><meta charset="utf-8">` +
      `<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow"><meta name="color-scheme" content="dark light">` +
      `<title>${esc(title)} // Instar</title><link rel="icon" type="image/png" href="/icon.png"><script src="/kit-theme.js"></script>` +
      `<link rel="stylesheet" href="/kit-fonts.css"><link rel="stylesheet" href="/kit-tokens.css"><link rel="stylesheet" href="/kit-theme.css"><link rel="stylesheet" href="/style.css"></head>` +
      `<body><main class="page oauth"><div class="oauth-top"><span>Instar</span><button type="button" data-mc-theme-toggle></button></div><div class="card">${inner}</div></main></body></html>`;
  }

  function authorizeGet(req: IncomingMessage, res: ServerResponse, url: URL) {
    const q = url.searchParams;
    const ask = checkAsk(q);
    if (typeof ask === "string") return d.send(res, 400, page("Cannot connect", `<h1>Cannot connect</h1><p>${esc(ask)}</p>`), "text/html; charset=utf-8");
    // A malformed ask is shown here, not sent back, so /authorize never works as a redirector (review 2026-12-06).
    const fail = (_error: string, description: string) => d.send(res, 400, page("Cannot connect", `<h1>Cannot connect</h1><p>This app needs an update before it can connect to Instar.</p><p class="muted">${esc(description)}</p><div class="oauth-actions"><a class="button" href="/">Back to Instar</a></div>`), "text/html; charset=utf-8");
    if (q.get("response_type") !== "code") return fail("unsupported_response_type", "Only response_type=code.");
    if (q.get("code_challenge_method") !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(ask.challenge)) return fail("invalid_request", "PKCE with S256 is required.");
    if (!okResource(ask.res)) return fail("invalid_target", `The resource is ${resource}.`);
    const person = d.person(req);
    if (!person) return go(res, `/auth/mcg/start?next=${encodeURIComponent(url.pathname + url.search)}`);
    const host = new URL(ask.redirectUri).host;
    // The browser checks form-action on the redirect after Allow too, so this page lets the form go back to the app's own address.
    const csp = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; " +
      `form-action 'self' ${new URL(ask.redirectUri).origin}`;
    const hidden = ["client_id", "redirect_uri", "state", "code_challenge", "resource"].map((k) => `<input type="hidden" name="${k}" value="${esc(k === "redirect_uri" ? ask.redirectUri : q.get(k) || "")}">`).join("");
    return d.send(res, 200, page("Connect an AI app", [
      `<h1>Connect ${esc(ask.client.name)} to Instar</h1>`,
      `<p class="muted">This name comes from the app.</p>`,
      `<p>Signed in as <strong>${esc(person.name)}</strong> (${esc(person.role)}). After you press Allow, you go back to <strong>${esc(host)}</strong>.</p>`,
      `<form method="post" action="/authorize">${hidden}`,
      `<fieldset><legend>What may this AI do?</legend>`,
      `<label class="check"><input type="radio" name="level" value="full" checked> Full access. The AI may do what you may do on these pages.</label>`,
      `<label class="check"><input type="radio" name="level" value="read"> Read only. The AI may read, and change nothing.</label></fieldset>`,
      `<p>You can switch it off any time in Settings, Give your AI access.</p>`,
      `<div class="oauth-actions"><button type="submit" class="primary" name="answer" value="allow">Allow</button> <button type="submit" name="answer" value="deny">Cancel</button></div></form>`
    ].join("")), "text/html; charset=utf-8", { "content-security-policy": csp });
  }

  async function authorizePost(req: IncomingMessage, res: ServerResponse) {
    if (!d.sameOrigin(req)) return d.send(res, 403, page("Cannot connect", "<h1>Cannot connect</h1><p>Allow has to be pressed on Instar's own page. Start connecting again from the app.</p>"), "text/html; charset=utf-8");
    const person = d.person(req);
    if (!person) return d.send(res, 401, page("Signed out", `<h1>Signed out</h1><p>Your Instar sign-in ended. Sign in, then start connecting again from the app.</p><div class="oauth-actions"><a class="button primary" href="/auth/mcg/start">Sign in with MaggotClaw</a></div>`), "text/html; charset=utf-8");
    const raw = await d.readBody(req, 20_000);
    const q = new URLSearchParams(raw ?? "");
    const ask = checkAsk(q);
    if (typeof ask === "string") return d.send(res, 400, page("Cannot connect", `<h1>Cannot connect</h1><p>${esc(ask)}</p>`), "text/html; charset=utf-8");
    if (q.get("answer") !== "allow") return go(res, back(ask.redirectUri, { error: "access_denied", error_description: "The person pressed Cancel.", state: ask.state, iss: base }));
    if (!/^[A-Za-z0-9_-]{43}$/.test(ask.challenge)) return go(res, back(ask.redirectUri, { error: "invalid_request", error_description: "PKCE with S256 is required.", state: ask.state, iss: base }));
    const level: AiLevel = q.get("level") === "read" ? "read" : "full";
    const code = d.newSecret("instar_code_");
    d.mutate((s) => {
      s.oauthCodes = s.oauthCodes.filter((c) => c.expiresAt > Date.now() && !c.used);
      s.oauthCodes.push({ codeHash: sha256(code), clientId: ask.client.id, personId: person.id, level, redirectUri: ask.redirectUri, challenge: ask.challenge, resource: ask.res, createdAt: Date.now(), expiresAt: Date.now() + OAUTH_CODE_MINUTES * 60_000, used: false });
    });
    return go(res, back(ask.redirectUri, { code, state: ask.state, iss: base }));
  }

  // ---- POST /token: code -> keys, refresh -> new keys for the same sign-in ----
  async function token(req: IncomingMessage, res: ServerResponse) {
    if (d.limited(req, "oauth-token", 20)) return oauthError(res, 429, "slow_down", "Too many wrong codes from here. Wait 15 minutes.");
    const raw = await d.readBody(req, 20_000);
    const ct = String(req.headers["content-type"] || "");
    let q: URLSearchParams;
    if (/^application\/json\b/i.test(ct)) { try { q = new URLSearchParams(JSON.parse(raw || "{}")); } catch { return oauthError(res, 400, "invalid_request", "Bad JSON."); } }
    else q = new URLSearchParams(raw ?? "");
    const grant = q.get("grant_type");
    const issue = (t: Token) => {
      const access = d.newSecret("instar_ai_"), refresh = d.newSecret("instar_refresh_");
      t.hash = sha256(access); t.refreshHash = sha256(refresh); t.accessUntil = Date.now() + OAUTH_ACCESS_HOURS * 3600_000;
      return { access_token: access, token_type: "Bearer", expires_in: OAUTH_ACCESS_HOURS * 3600, refresh_token: refresh, scope: "instar" };
    };
    // Only wrong codes count toward the lockout. A refresh key is too long to guess, and claude.ai's connectors
    // share their addresses, so one person's stale refresh must not lock out everyone's (review 2026-12-06).
    const bad = (e: string, m: string, count = true) => { if (count) d.strike(req, "oauth-token"); return oauthError(res, 400, e, m); };
    if (!okResource(q.get("resource"))) return oauthError(res, 400, "invalid_target", `The resource is ${resource}.`);

    if (grant === "authorization_code") {
      const out = d.mutate((s) => {
        const c = s.oauthCodes.find((x) => x.codeHash === sha256(q.get("code") || ""));
        if (!c || c.used || c.expiresAt <= Date.now()) return "That code is not known, was used, or ran out.";
        c.used = true;   // a code is spent on its first try, right or wrong
        if (c.clientId !== q.get("client_id")) return "That code belongs to another app.";
        if (c.redirectUri !== (q.get("redirect_uri") || c.redirectUri)) return "redirect_uri does not match.";
        if (s256(q.get("code_verifier") || "") !== c.challenge) return "code_verifier does not match.";
        const person = s.people.find((x) => x.id === c.personId && !x.removed);
        if (!person) return "The person who allowed this is no longer on Instar's list.";
        const client = s.oauthClients.find((x) => x.id === c.clientId);
        if (!client) return "This app is no longer known to Instar. Remove the connector and add it again.";
        // Connecting the same app again replaces the person's older sign-in for it, so Settings shows one (review 2026-12-06).
        // Checked first and changed after, so a refused grant never loses the older sign-in.
        const older = s.tokens.filter((t) => t.kind === "ai" && !t.revoked && t.personId === person.id && t.oauthClientId === client.id);
        if (s.tokens.filter((t) => t.personId === person.id && !t.revoked && !(t.expiresAt && t.expiresAt <= Date.now()) && !older.includes(t)).length >= d.maxSignins)
          return `${person.name} already has ${d.maxSignins} AI sign-ins working. Switch one off in Settings first.`;
        for (const old of older) {
          old.revoked = true; old.revokedAt = Date.now(); old.revokedBy = person.name;
          s.locks = s.locks.filter((l) => l.holderId !== `ai:${old.id}`);
        }
        client.lastUsedAt = Date.now();
        const t: Token = { id: d.newId(), name: client.name, kind: "ai", hash: "", createdBy: person.name, createdAt: Date.now(), lastUsedAt: null, level: c.level, personId: person.id, expiresAt: null, label: client.name === "an AI app" ? "Connected AI app" : `Connected app ${client.name}`, oauthClientId: client.id };
        const keys = issue(t);
        s.tokens.push(t);
        d.logLine(s, { id: `ai:${t.id}`, name: `AI: ${t.name}`, role: person.role, kind: "ai" }, "signed in for the first time", `as a connected app, allowed by ${person.name}, ${c.level === "full" ? "full access" : "read only"}`);
        return keys;
      });
      return typeof out === "string" ? bad("invalid_grant", out) : d.json(res, 200, out);
    }
    if (grant === "refresh_token") {
      const out = d.mutate((s) => {
        const t = s.tokens.find((x) => x.kind === "ai" && x.refreshHash && x.refreshHash === sha256(q.get("refresh_token") || ""));
        if (!t || t.revoked || (t.expiresAt && t.expiresAt <= Date.now())) return "That refresh key is not known, or the sign-in was switched off.";
        if (q.get("client_id") && t.oauthClientId !== q.get("client_id")) return "That refresh key belongs to another app.";
        if (!s.people.some((x) => x.id === t.personId && !x.removed)) return "The person who allowed this is no longer on Instar's list.";
        return issue(t);
      });
      return typeof out === "string" ? bad("invalid_grant", out, false) : d.json(res, 200, out);
    }
    return oauthError(res, 400, "unsupported_grant_type", "grant_type must be authorization_code or refresh_token.");
  }

  return { asMeta, prMeta, challenge, register, authorizeGet, authorizePost, token };
}
