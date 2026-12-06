// Instar look 1.0.0 (MaggotClaw Games, 2026-12-06). Lets an AI see inside the Instar desktop program.
// The program is a Tauri app, its window is a WebView2 page. Started with a local debug port
// (instar-start.ps1 does that, 127.0.0.1 only), this reads the page like a browser tab.
//
//   node instar-look.mjs text              the words on screen now
//   node instar-look.mjs shot <file.png>   a picture of the window
//   node instar-look.mjs eval "<js>"       run a read-only expression in the page and print the result
//   node instar-look.mjs click "<words>"   click the button or link with those words
//
// Port: INSTAR_DEBUG_PORT (default 9333).
import { writeFileSync } from "node:fs";

const port = Number(process.env.INSTAR_DEBUG_PORT || 9333);
const [cmd = "text", arg] = process.argv.slice(2);

function fail(msg, code = 1) { process.stderr.write(msg + "\n"); process.exit(code); }

let targets;
try {
  const r = await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(3000) });
  targets = await r.json();
} catch (err) {
  if (err?.name === "TimeoutError") fail(`Something is on 127.0.0.1:${port} but it did not answer within 3 seconds. Instar may be frozen. Close it and start it again with instar-start.ps1.`, 7);
  fail(`Instar is not open with its look-in port (127.0.0.1:${port}). Start it with instar-start.ps1, or close Instar and start it that way. A copy opened from the Start menu cannot be looked into.`, 3);
}
const page = targets.find((t) => t.type === "page" && /tauri\.localhost|localhost/.test(t.url)) || targets.find((t) => t.type === "page");
if (!page) fail("Instar is running but its window has no page yet. Wait a moment and try again.", 4);

const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((ok, bad) => { ws.onopen = ok; ws.onerror = () => bad(new Error("could not connect")); }).catch(() => fail("Could not connect to the Instar window. Is another tool attached to it?", 5));
let id = 0;
const pending = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
const send = (method, params = {}) => new Promise((ok) => { const n = ++id; pending.set(n, ok); ws.send(JSON.stringify({ id: n, method, params })); });
const evaluate = async (expression) => {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.result?.exceptionDetails) fail("The page said: " + (r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text), 6);
  return r.result?.result?.value;
};

const timer = setTimeout(() => fail("Instar did not answer within 15 seconds. It may be busy or frozen.", 7), 15000);
if (cmd === "text") {
  process.stdout.write(`${await evaluate("document.title")}\n\n${await evaluate("document.body.innerText")}\n`);
} else if (cmd === "shot") {
  if (!arg) fail("usage: node instar-look.mjs shot <file.png>", 2);
  const r = await send("Page.captureScreenshot", { format: "png" });
  if (!r.result?.data) fail("The window could not be pictured (is it minimised?).", 8);
  writeFileSync(arg, Buffer.from(r.result.data, "base64"));
  process.stdout.write(`saved ${arg}\n`);
} else if (cmd === "eval") {
  process.stdout.write(JSON.stringify(await evaluate(arg ?? "location.href"), null, 2) + "\n");
} else if (cmd === "click") {
  const words = JSON.stringify(String(arg ?? "").toLowerCase());
  const hit = await evaluate(`(() => { const w = ${words}; const el = [...document.querySelectorAll("button, a, [role=button], summary")].find((e) => (e.innerText || e.getAttribute("aria-label") || "").trim().toLowerCase().includes(w)); if (!el) return null; el.click(); return (el.innerText || el.getAttribute("aria-label")).trim(); })()`);
  if (!hit) fail(`No button or link with the words "${arg}" on screen now.`, 9);
  process.stdout.write(`clicked "${hit}"\n`);
} else fail("commands: text | shot <file.png> | eval \"<js>\" | click \"<words>\"", 2);
clearTimeout(timer);
ws.close();
