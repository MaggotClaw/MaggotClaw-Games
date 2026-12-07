import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// The kit's theme.js has to run as a plain script before the first paint, so it cannot go through the module
// bundle. It stays in src/kit with the rest of the kit and is served as it is at /kit-theme.js.
const themeScript = fileURLToPath(new URL("./src/kit/theme.js", import.meta.url));
const kitTheme = (): Plugin => ({
  name: "kit-theme",
  configureServer(server) {
    server.middlewares.use("/kit-theme.js", (_req, res) => {
      res.setHeader("content-type", "text/javascript");
      res.end(readFileSync(themeScript));
    });
  },
  generateBundle() {
    this.emitFile({ type: "asset", fileName: "kit-theme.js", source: readFileSync(themeScript) });
    // the font licences (SIL OFL) go out beside the hashed font files in assets/
    for (const [dir, name] of [["bricolage", "Bricolage"], ["inter", "Inter"], ["jetbrains-mono", "JetBrainsMono"]]) {
      const ofl = fileURLToPath(new URL(`./src/kit/fonts/${dir}/OFL.txt`, import.meta.url));
      this.emitFile({ type: "asset", fileName: `assets/${name}-OFL.txt`, source: readFileSync(ofl) });
    }
  }
});

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const target = env.LONG_ROT_MCP_URL || "http://127.0.0.1:3000";
  return {
    plugins: [react(), kitTheme()],
    server: {
      host: "127.0.0.1",
      port: 4173,
      proxy: {
        "/mcp": {
          target,
          changeOrigin: true
        }
      },
      watch: {
        ignored: ["**/src-tauri/target/**"]
      }
    }
  };
});
