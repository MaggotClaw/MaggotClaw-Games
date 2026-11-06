// The Light / Dark / System switch on the desktop side. The kit's theme.js (loaded in index.html
// before any stylesheet) does the work: it sets the side before first paint and keeps it in
// localStorage, which lasts because the app's origin stays the same between runs. Here: fill the
// controls in from React, keep the Windows title bar on the same side, keep every open window in step.
import { createElement, useEffect } from "react";

interface MCThemeApi { get(): string; mount(scope?: Element): void; reload(): void }
const kit = () => (window as unknown as { MCTheme?: MCThemeApi }).MCTheme;

export const THEME_KEY = "mc-theme:instar";

// What the native window should be told. System hands the title bar back to Windows.
export function windowThemeFor(mode: string | undefined): "light" | "dark" | null {
  return mode === "light" || mode === "dark" ? mode : null;
}

async function paintWindow() {
  if (!("__TAURI_INTERNALS__" in window)) return;
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().setTheme(windowThemeFor(kit()?.get()));
  } catch { /* the page is still right; only the title bar stays as it was */ }
}

export function followThemeInWindow(): void {
  document.addEventListener("mc-themechange", () => { void paintWindow(); });
  window.addEventListener("storage", (event) => { if (event.key === THEME_KEY) kit()?.reload(); });
  void paintWindow();
}

export function ThemeToggle() {
  useEffect(() => { kit()?.mount(); }, []);
  return createElement("button", { "data-mc-theme-toggle": "" });
}

export function ThemeSwitch() {
  useEffect(() => { kit()?.mount(); }, []);
  return createElement("div", { "data-mc-theme-switch": "" });
}
