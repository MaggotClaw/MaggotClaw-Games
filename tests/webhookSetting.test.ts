import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as discordLink from "../src/discordLink";
import {
  getRequestWebhook,
  NO_WEBHOOK_MESSAGE,
  REQUEST_WEBHOOK_KEY,
  requestWebhookConfigured,
  sendRequestToDiscord,
  setRequestWebhook
} from "../src/discordLink";

// A small in-memory stand-in for the browser's localStorage.
function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() { return data.size; },
    clear: () => data.clear(),
    getItem: (key: string) => (data.has(key) ? data.get(key)! : null),
    key: (index: number) => [...data.keys()][index] ?? null,
    removeItem: (key: string) => { data.delete(key); },
    setItem: (key: string, value: string) => { data.set(key, String(value)); }
  };
}

const WEBHOOK_IN_TEXT = /https:\/\/(?:discord|discordapp)\.com\/api\/webhooks\/\d{6,}\/[\w-]{20,}/;

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full));
    else if (/\.(ts|tsx|js|mjs|json|rs)$/.test(name)) out.push(full);
  }
  return out;
}

describe("request webhook comes from the setting only", () => {
  const saved = (globalThis as { localStorage?: Storage }).localStorage;
  beforeEach(() => {
    (globalThis as { localStorage?: Storage }).localStorage = memoryStorage();
  });
  afterEach(() => {
    (globalThis as { localStorage?: Storage }).localStorage = saved;
  });

  it("has no built-in default", () => {
    expect("DEFAULT_REQUEST_WEBHOOK" in discordLink).toBe(false);
    expect(getRequestWebhook()).toBe("");
    expect(requestWebhookConfigured()).toBe(false);
  });

  it("uses the webhook the owner pasted into Settings", () => {
    setRequestWebhook("  https://discord.com/api/webhooks/123456/abc-DEF_ghi  ");
    expect(localStorage.getItem(REQUEST_WEBHOOK_KEY)).toBe("https://discord.com/api/webhooks/123456/abc-DEF_ghi");
    expect(getRequestWebhook()).toBe("https://discord.com/api/webhooks/123456/abc-DEF_ghi");
    expect(requestWebhookConfigured()).toBe(true);
  });

  it("does not count an address that is not a Discord webhook", () => {
    setRequestWebhook("https://example.com/hook");
    expect(requestWebhookConfigured()).toBe(false);
  });

  it("sends nothing and reports false when no webhook is set", async () => {
    await expect(sendRequestToDiscord("hello")).resolves.toBe(false);
  });

  it("says plainly what happened when no webhook is set", () => {
    expect(NO_WEBHOOK_MESSAGE).toMatch(/No Discord webhook is set/);
  });

  it("falls back to no webhook when storage cannot be read", () => {
    (globalThis as { localStorage?: Storage }).localStorage = undefined;
    expect(getRequestWebhook()).toBe("");
  });
});

describe("no Discord webhook address is written in the source", () => {
  it("finds none in src, src-tauri/src, web, door or scripts", () => {
    const root = join(__dirname, "..");
    const dirs = ["src", "src-tauri/src", "web", "door", "scripts"].map((d) => join(root, d));
    const hits = dirs
      .flatMap((dir) => { try { return sourceFiles(dir); } catch { return []; } })
      .filter((file) => !file.includes("node_modules"))
      .filter((file) => WEBHOOK_IN_TEXT.test(readFileSync(file, "utf8")));
    expect(hits).toEqual([]);
  });
});
