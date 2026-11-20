import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { windowThemeFor } from "../src/theme";
import { latestLine } from "../src/updates";

const read = (path: string) => readFileSync(path, "utf8");

describe("Light / Dark / System switch", () => {
  it("sets the side before any stylesheet, dark on the desktop and on the website (owner 2026-11-08: the default is always dark)", () => {
    const desktop = read("index.html");
    expect(desktop).toContain('data-mc-default="dark"');
    expect(desktop).toContain('src="/kit-theme.js"');
    const web = read("web/public/index.html");
    expect(web).toContain('data-mc-default="dark"');
    expect(web.indexOf("/kit-theme.js")).toBeLessThan(web.indexOf('rel="stylesheet"'));
  });
  it("has both controls on both sides", () => {
    const app = read("src/App.tsx");
    expect(app).toContain("<ThemeToggle />");
    expect(app).toContain("<ThemeSwitch />");
    const web = read("web/client/app.ts");
    expect(web).toContain("data-mc-theme-toggle");
    expect(web).toContain("data-mc-theme-switch");
  });
  it("the main button reads highlight, and the website no longer forces dark", () => {
    expect(read("src/styles.css")).toContain("background: var(--color-highlight) !important");
    const css = read("web/public/style.css");
    expect(css).toContain(".primary { background: var(--color-highlight)");
    expect(css).not.toContain("color-scheme: dark");
  });
  it("hands the title bar back to Windows on System", () => {
    expect(windowThemeFor("light")).toBe("light");
    expect(windowThemeFor("dark")).toBe("dark");
    expect(windowThemeFor("system")).toBeNull();
    expect(read("src-tauri/capabilities/default.json")).toContain("core:window:allow-set-theme");
  });
});

describe("the update line always names the latest version", () => {
  it("while checking, when current, when newer exists, and when the feed is down", () => {
    expect(latestLine(null, true)).toBe("Latest version: checking…");
    expect(latestLine({ state: "current", current: "1.29.0-beta", latest: "1.28.5-beta" }, false)).toBe("Latest version: 1.28.5-beta");
    expect(latestLine({ state: "available", info: { version: "2.0.0", url: null, page: "", notes: "" } }, false)).toBe("Latest version: 2.0.0");
    expect(latestLine({ state: "error", message: "x" }, false)).toContain("could not be reached");
  });
});
