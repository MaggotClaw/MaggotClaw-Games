// Web Instar - start the server, or run an admin command.
//
//   On the server (bundled by web/build.mjs, Node 18):
//     node /opt/instar-web/server.mjs                       serve
//     node /opt/instar-web/server.mjs adm invite --name Maggot --role owner
//     node /opt/instar-web/server.mjs adm token --name "MCG sync" --kind sync
//     node /opt/instar-web/server.mjs adm people
//   On a PC (Node 22.18+, straight from the TypeScript):
//     npm run web            serve the local book copy on http://127.0.0.1:8102
//     npm run web -- adm ... the same admin commands
//
// Settings (environment; the unit file sets them on the server):
//   HOST (127.0.0.1)  PORT (8102)  INSTAR_DATA (data folder)  INSTAR_PUBLIC_URL
//   INSTAR_PROJECT ("The Long Rot")  INSTAR_BOOK (PC only: read this workspace
//   folder as the book instead of an uploaded copy)
//   MCG_SITE_SECRET  MCG_HUB_PUBLIC  MCG_HUB_BACK  MCG_SSO=0 (MaggotClaw sign-in)

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isRole } from "./core.ts";
import { createWebServer, readVersion } from "./server.ts";

declare const __INSTAR_VERSION__: string | undefined;

const here = dirname(fileURLToPath(import.meta.url));
const bundled = typeof __INSTAR_VERSION__ === "string";
const env = process.env;

const version = bundled ? (__INSTAR_VERSION__ as string) : readVersion(join(here, "..", "package.json"));
const host = env.HOST || "127.0.0.1";
const port = Number(env.PORT || 8102);
const dataDir = resolve(env.INSTAR_DATA || (bundled ? "/var/lib/instar" : join(env.USERPROFILE || homedir(), ".instar-web")));
const publicUrl = (env.INSTAR_PUBLIC_URL || `http://${host}:${port}`).replace(/\/$/, "");
const publicDir = bundled ? join(here, "public") : join(here, "dist", "public");

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}

const web = () => createWebServer({
  dataDir, publicDir, publicUrl, version,
  // On a PC the server can read the program's own workspace directly instead
  // of an uploaded copy - handy for trying it out. Never on the server.
  localBook: !bundled && env.INSTAR_BOOK ? env.INSTAR_BOOK : undefined,
  project: env.INSTAR_PROJECT || "The Long Rot",
  mcg: {
    secret: env.MCG_SITE_SECRET || "",
    hubPublic: env.MCG_HUB_PUBLIC || "https://account.maggotclawgames.com",
    hubBack: env.MCG_HUB_BACK || "http://127.0.0.1:8097",
    enabled: env.MCG_SSO !== "0"
  }
});

const args = process.argv.slice(2);
if (args[0] === "adm") {
  const [, command, ...rest] = args;
  const app = web();
  try {
    if (command === "invite") {
      const role = flag(rest, "role") || "reader";
      if (!isRole(role)) throw new Error("--role must be owner, editor or reader");
      const r = app.createInvite("command line", flag(rest, "name"), role, flag(rest, "days") || 7);
      process.stdout.write(`Invitation for ${r.name} (${r.role}), valid ${r.days} days - give them this link, it is shown once:\n${r.link}\n`);
    } else if (command === "owner") {
      // Seed the owner straight from his MaggotClaw account's private ID for "instar"
      // (computed on the box from the hub's own pairwise_sub), so no invitation link is needed.
      const sub = flag(rest, "sub") || "";
      const name = (flag(rest, "name") || "").trim().slice(0, 60);
      if (!/^s_[a-z2-7]{26}$/.test(sub) || !name) throw new Error("usage: adm owner --sub s_<26 chars> --name <name>");
      const out = app.instar.mutate((s) => {
        const have = s.people.find((p) => p.sub === sub && !p.removed);
        if (have) { have.role = "owner"; return `already there: ${have.id} ${have.name} (now owner)`; }
        const p = { id: `p_${Date.now().toString(36)}`, name, role: "owner" as const, sub, createdAt: Date.now(), lastSeenAt: null };
        s.people.push(p);
        app.instar.log(s, null, "owner seeded", `${name} (MaggotClaw account) from the command line`);
        return `owner added: ${p.id} ${name}`;
      });
      process.stdout.write(out + "\n");
    } else if (command === "remove") {
      // Take someone off the list (same as the People page's Remove). --purge also deletes the record itself and
      // the invitation it came from (for throwaway TEST-DELETE-ME people after a live check).
      const id = flag(rest, "id") || "";
      const purge = rest.includes("--purge");
      const out = app.instar.mutate((s) => {
        const p = s.people.find((x) => x.id === id);
        if (!p) throw new Error(`no person ${id}`);
        if (purge && !/^TEST-DELETE-ME/i.test(p.name)) throw new Error("--purge is only for TEST-DELETE-ME people");
        s.sessions = s.sessions.filter((x) => x.personId !== p.id);
        s.locks = s.locks.filter((l) => l.holderId !== p.id);
        if (purge) {
          s.people = s.people.filter((x) => x.id !== p.id);
          s.invites = s.invites.filter((i) => i.usedBy !== p.id);
          s.comments = s.comments.filter((c) => c.byId !== p.id);
          if (p.sub) { s.requests = s.requests.filter((r) => r.sub !== p.sub); s.applicants = s.applicants.filter((a) => a.sub !== p.sub); }
        } else p.removed = true;
        app.instar.log(s, null, purge ? "purged test person" : "removed", `${p.name} (command line)`);
        return `${purge ? "purged" : "removed"}: ${p.id} ${p.name}`;
      });
      process.stdout.write(out + "\n");
    } else if (command === "token") {
      const r = app.createToken("command line", flag(rest, "name"), flag(rest, "kind") || "ai", rest.includes("--may-handle-access-requests"), flag(rest, "read-as") || "reader");
      process.stdout.write(`${r.kind} token "${r.name}"${r.read ? ` (read only, as ${r.read})` : ""}${r.requests ? " (may handle access requests)" : ""} - shown once, keep it like a password:\n${r.token}\n`);
    } else if (command === "requests") {
      // list access requests; --purge-test drops TEST-DELETE-ME requests (after a live check)
      const purge = rest.includes("--purge-test");
      const out = app.instar.mutate((s) => {
        if (purge) {
          const before = s.requests.length;
          const gone = new Set(s.requests.filter((r) => /^TEST-DELETE-ME/i.test(r.name)).map((r) => r.sub));
          s.requests = s.requests.filter((r) => !/^TEST-DELETE-ME/i.test(r.name));
          s.applicants = s.applicants.filter((a) => !gone.has(a.sub));
          if (before !== s.requests.length) app.instar.log(s, null, "purged test requests", `${before - s.requests.length} (command line)`);
        }
        return s.requests.map((r) => `${r.id}  ${r.status.padEnd(11)} ${r.role.padEnd(6)} ${r.name}`).join("\n");
      });
      process.stdout.write((out || "no access requests") + "\n");
    } else if (command === "people") {
      const s = app.store.load();
      for (const p of s.people.filter((x) => !x.removed)) process.stdout.write(`${p.id}  ${p.role.padEnd(6)}  ${p.name}${p.sub ? "  (MaggotClaw)" : ""}\n`);
      for (const t of s.tokens.filter((x) => !x.revoked)) process.stdout.write(`token ${t.id}  ${t.kind.padEnd(4)}  ${t.name}${t.requests ? "  (may handle access requests)" : ""}\n`);
      process.stdout.write(`${s.requests.filter((r) => r.status === "waiting").length} access request(s) waiting\n`);
      process.stdout.write(`${s.invites.filter((i) => !i.usedBy && i.expiresAt > Date.now()).length} open invitation(s); last sync ${s.lastSyncAt ? new Date(s.lastSyncAt).toISOString() : "never"}\n`);
    } else {
      process.stdout.write("usage: adm invite --name <name> --role owner|editor|reader [--days 7] | adm owner --sub <sub> --name <name> | adm remove --id <id> [--purge] | adm token --name <name> --kind ai|ai-read|sync [--read-as reader|editor] [--may-handle-access-requests] | adm requests [--purge-test] | adm people\n");
      process.exitCode = 2;
    }
  } catch (err) {
    process.stderr.write(`${(err as Error).message}\n`);
    process.exitCode = 1;
  } finally {
    app.close();
  }
} else {
  const app = web();
  app.server.listen(port, host, () => {
    process.stderr.write(`Web Instar ${version} on http://${host}:${port} (public ${publicUrl}; data ${dataDir}; MaggotClaw sign-in ${app.mcg.enabled() ? "on" : "off"})\n`);
    if (!existsSync(join(publicDir, "index.html"))) process.stderr.write("The page is not built yet: run npm run web:build\n");
    if (!app.store.load().people.some((p) => p.role === "owner" && !p.removed)) {
      process.stderr.write("Nobody is the owner yet. Make the first invitation with: adm invite --name <you> --role owner\n");
    }
  });
  const stop = () => { app.close(); setTimeout(() => process.exit(0), 200).unref(); };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}
