// Build Web Instar into web/dist/ (npm run web:build):
//   server.mjs     the whole server in one file, for the VPS's Node 18 (no npm there)
//   public/        index.html, style.css, app.js (the page), icon.png
//   ops/           the unit, Caddy block and install scripts (web/ops)
// esbuild comes with Vite, so nothing new is installed.

import { build } from "esbuild";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..");
const dist = join(here, "dist");
const version = JSON.parse(readFileSync(join(repo, "package.json"), "utf8")).version;

// Empty dist/ rather than removing it: a server started from inside it keeps the folder open on Windows.
if (existsSync(dist)) for (const entry of readdirSync(dist)) rmSync(join(dist, entry), { recursive: true, force: true });
mkdirSync(join(dist, "public"), { recursive: true });

await build({
  entryPoints: [join(here, "main.ts")],
  outfile: join(dist, "server.mjs"),
  bundle: true, platform: "node", target: "node18", format: "esm",
  define: { __INSTAR_VERSION__: JSON.stringify(version) },
  banner: { js: `// Web Instar ${version} - built from the maggotclaw-games repo, web/ (Instar Blueprint 5.4). Do not edit; run npm run web:build.` },
  logLevel: "warning"
});

await build({
  entryPoints: [join(here, "client", "app.ts")],
  outfile: join(dist, "public", "app.js"),
  bundle: true, platform: "browser", target: "es2020", format: "esm", minify: true,
  logLevel: "warning"
});

// backup copies (*.bak-*) stay on the PC; the server would otherwise serve them.
cpSync(join(here, "public"), join(dist, "public"), { recursive: true, filter: (f) => !/\.bak/i.test(basename(f)) });
cpSync(join(repo, "src-tauri", "icons", "128x128.png"), join(dist, "public", "icon.png"));
cpSync(join(here, "ops"), join(dist, "ops"), { recursive: true });
process.stdout.write(`Web Instar ${version} built in ${dist}\n`);
