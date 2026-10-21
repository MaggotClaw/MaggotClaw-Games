// "Sign in with MaggotClaw" for Web Instar - the same relying-party protocol
// as Tether's mcg.js (MaggotClaw Account Blueprint 4.4), ported to TypeScript.
//
// Authorization code + PKCE (S256): the browser goes to the hub's /authorize,
// comes back to /auth/mcg/callback with a one-time 60 s code, and Instar swaps
// it for its PRIVATE per-site ID (`sub`) over 127.0.0.1 (the back-channel),
// signed with the shared site secret. Instar never sees the hub username or
// which other sites the person uses.
// Signature: X-MCG-Site, X-MCG-Time, X-MCG-Sig = hex HMAC-SHA256(secret, time \n METHOD \n path?query \n body).

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { request, type IncomingMessage } from "node:http";

export interface McgOptions {
  secret: string;
  hubPublic: string;           // https://account.maggotclawgames.com
  hubBack: string;             // http://127.0.0.1:8097
  redirect: string;            // https://instar.maggotclawgames.com/auth/mcg/callback
  site: string;                // the hub's client id: "instar"
  enabled: boolean;            // MCG_SSO=0 switches it off
}

export interface Pending { state: string; verifier: string; next: string; invite: string | null; at: number }

export const b64u = (buf: Buffer) => buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export const sameStr = (a: string, b: string) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};

export function createMcg(o: McgOptions) {
  const enabled = () => o.enabled && o.secret.length >= 32;
  const sig = (t: string, method: string, path: string, body: string) =>
    createHmac("sha256", o.secret).update(`${t}\n${method}\n${path}\n`).update(body || "").digest("hex");

  function call(method: string, path: string, obj?: object): Promise<{ status: number; json: Record<string, unknown> }> {
    return new Promise((resolveCall) => {
      const body = obj ? JSON.stringify(obj) : "";
      const t = String(Math.floor(Date.now() / 1000));
      const rq = request(new URL(o.hubBack.replace(/\/$/, "") + path), {
        method, timeout: 5000,
        headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body), "x-mcg-site": o.site, "x-mcg-time": t, "x-mcg-sig": sig(t, method, path, body) }
      }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (d: Buffer) => chunks.push(d));
        res.on("end", () => {
          let json: Record<string, unknown> = {};
          try { json = JSON.parse(Buffer.concat(chunks).toString() || "{}"); } catch { /* not JSON */ }
          resolveCall({ status: res.statusCode ?? 0, json });
        });
      });
      rq.on("timeout", () => rq.destroy(new Error("timeout")));
      rq.on("error", () => resolveCall({ status: 0, json: {} }));
      rq.end(body);
    });
  }

  // Short-lived pre-sessions (state + PKCE verifier + the invite being
  // accepted), keyed by a random id in a cookie. In memory: a restart in the
  // middle of a sign-in just means "start again".
  const pending = new Map<string, Pending>();
  const TTL = 10 * 60_000;
  const sweep = setInterval(() => { const now = Date.now(); for (const [k, v] of pending) if (now - v.at > TTL) pending.delete(k); }, 60_000);
  sweep.unref();

  function start(next: string, invite: string | null) {
    const verifier = b64u(randomBytes(48));
    const state = b64u(randomBytes(24));
    if (pending.size > 2000) pending.delete(pending.keys().next().value as string);
    const id = b64u(randomBytes(24));
    pending.set(id, { state, verifier, next, invite, at: Date.now() });
    const q = new URLSearchParams({
      client_id: o.site, redirect_uri: o.redirect, response_type: "code", state,
      code_challenge: b64u(createHash("sha256").update(verifier).digest()), code_challenge_method: "S256"
    });
    return { id, url: `${o.hubPublic.replace(/\/$/, "")}/authorize?${q}` };
  }

  async function finish(id: string | undefined, code: string, state: string): Promise<{ sub?: string; error?: string; pending?: Pending }> {
    const p = id ? pending.get(id) : undefined;
    if (id) pending.delete(id);
    if (!p || Date.now() - p.at > TTL || !state || !sameStr(p.state, state)) return { error: "This sign-in expired or didn't start here. Try again." };
    const r = await call("POST", "/token", { code, code_verifier: p.verifier, redirect_uri: o.redirect });
    if (r.status !== 200 || !r.json.sub) return { error: r.status === 0 ? "MaggotClaw sign-in is unavailable right now. Try again in a minute." : "MaggotClaw sign-in failed. Try again.", pending: p };
    return { sub: String(r.json.sub), pending: p };
  }

  // hub -> Instar notices arrive from 127.0.0.1 only (never through Caddy), signed.
  function verifyIncoming(req: IncomingMessage, body: string, path: string): boolean {
    if (!enabled()) return false;
    if (req.headers["x-real-ip"] || req.headers["x-forwarded-for"]) return false;
    const ra = req.socket.remoteAddress || "";
    if (!(ra === "127.0.0.1" || ra === "::1" || ra === "::ffff:127.0.0.1")) return false;
    const t = String(req.headers["x-mcg-time"] || "");
    if (!/^\d+$/.test(t) || Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
    return sameStr(sig(t, "POST", path, body), String(req.headers["x-mcg-sig"] || ""));
  }

  return { enabled, start, finish, verifyIncoming, options: o, stop: () => clearInterval(sweep) };
}

export type Mcg = ReturnType<typeof createMcg>;
