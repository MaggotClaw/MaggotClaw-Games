// Web Instar - the page. Plain DOM, no framework: one file bundled by
// web/build.mjs. It reuses the program's own sentence splitter so read-aloud
// and sentence comments line up the same way they do in Reader Mode.
//
// Screens (hash routes): #/ chapters, #/read/<n>, #/edit/<n>, #/codex,
// #/codex/<key>, #/review, #/people, #/log, #/settings. /invite#<code> is the invitation.

import { segmentDocument, unwrapHardLines } from "../../src/segmenter.ts";
import type { Segment } from "../../src/types.ts";

type Role = "owner" | "editor" | "reader";
interface Applicant { status: "none" | "waiting" | "turned_down" | "approved"; role?: string; name?: string; note?: string; at?: number; reason?: string | null }
interface Me { person: { id: string; name: string; role: Role; linked: boolean } | null; applicant?: Applicant | null; waitingRequests?: number; mcg: boolean; project: string; version: string }
interface AccessRequest { id: string; name: string; role: string; note: string; at: number; status: string; decidedBy: string | null; decidedAt: number | null; reason: string | null }
interface DocRef { file: string; version: string | null; format: string }
interface Chapter { chapter: number; title: string; reader: DocRef | null; draft: DocRef | null; blueprint: DocRef | null; segments: Array<DocRef & { part: number }>; lockedBy: string | null; ready?: boolean }
interface ChapterText { chapter: number; title: string; part: string; file: string; version: string | null; text: string; truncated: boolean; lockedBy: string | null }
interface Comment { id: string; chapter: number; part: string; version: string | null; sentence: number | null; anchor: string; text: string; byName: string; at: number; answer: string | null; answeredBy: string | null }
interface Proposal { id: string; chapter: number; part: string; segment: number | null; baseFile: string; baseVersion: string | null; note: string; chars: number; byName: string; byKind: string; at: number; status: string; decidedBy: string | null; reason: string | null }

const app = document.getElementById("app")!;
let me: Me = { person: null, mcg: false, project: "The Long Rot", version: "" };

// ---- tiny DOM helper ---------------------------------------------------------------

type Child = Node | string | null | undefined | false;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, unknown> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v as EventListener);
    else if (k === "class") el.className = String(v);
    else if (k === "value") (el as HTMLInputElement).value = String(v);
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of children) if (c != null && c !== false) el.append(c);
  return el;
}
const when = (ms: number) => new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(path, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers: init.body === undefined ? {} : { "content-type": "application/json" },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    credentials: "same-origin"
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error || `The server said ${res.status}.`);
  return data as T;
}

function notice(text: string, kind: "ok" | "warn" = "warn") {
  const n = h("div", { class: `notice ${kind}`, role: "status" }, text);
  document.body.append(n);
  setTimeout(() => n.remove(), 6000);
}

const isEditor = () => me.person?.role === "owner" || me.person?.role === "editor";
const isOwner = () => me.person?.role === "owner";

// ---- frame -------------------------------------------------------------------------

function frame(title: string, ...content: Child[]) {
  speech.stop();
  document.title = `${title} // Instar`;
  const nav = me.person ? h("nav", { class: "nav", "aria-label": "Main" },
    h("a", { href: "#/" }, "Chapters"),
    isEditor() && h("a", { href: "#/codex" }, "Codex"),
    isOwner() && h("a", { href: "#/review" }, "Proposed changes"),
    isOwner() && h("a", { href: "#/people" }, "People", me.waitingRequests ? h("span", { class: "chip badge", title: "access requests waiting" }, String(me.waitingRequests)) : null),
    isOwner() && h("a", { href: "#/log" }, "Log"),
    h("a", { href: "#/settings" }, "Settings"),
    h("span", { class: "who" }, `${me.person.name} // ${me.person.role}`),
    h("button", { "data-mc-theme-toggle": "" }),
    h("button", { class: "ghost", onclick: async () => { await api("/api/logout", { body: {} }); location.href = "/"; } }, "Sign out")
  ) : h("nav", { class: "nav", "aria-label": "Main" }, h("button", { "data-mc-theme-toggle": "" }));
  app.replaceChildren(
    h("header", { class: "top" },
      h("a", { class: "brand", href: "#/" }, h("span", { class: "mark" }, "Instar"), h("span", { class: "book" }, `// ${me.project}`)),
      nav),
    h("main", { class: "page" }, h("h1", {}, title), ...content),
    h("footer", { class: "foot" }, `Web Instar ${me.version} · MaggotClaw Games · the book is the author's work - please don't share it`,
      h("span", { class: "foot-links" },
        h("a", { href: "https://maggotclawgames.com/#/privacy" }, "Privacy"),
        h("a", { href: "https://maggotclawgames.com/#/terms" }, "Terms")))
  );
  (window as unknown as { MCTheme?: { mount(): void } }).MCTheme?.mount();
}

const appearance = () => h("section", { class: "card appearance" }, h("h2", {}, "Appearance"), h("div", { "data-mc-theme-switch": "" }));

// A page loading its content shows grey blocks shaped like it, after 150 ms (App Standard 3).
function skeleton() {
  return h("div", { class: "skel" },
    h("span", { class: "skel-line w90" }), h("span", { class: "skel-line w75" }), h("span", { class: "skel-block" }),
    h("span", { class: "sr-only" }, "Loading"));
}

function errorBox(err: unknown) {
  return h("div", { class: "card warn" }, (err as Error).message);
}

// ---- signed out / invitation ---------------------------------------------------------------

const ERRORS: Record<string, string> = {
  "not-invited": "Your MaggotClaw account is not on the list for this book yet. Ask the author for an invitation link.",
  "cancelled": "Sign-in was cancelled.",
  "mcg-off": "MaggotClaw sign-in is switched off on this server. Use your invitation link."
};

function signedOut() {
  const e = new URLSearchParams(location.search).get("e");
  frame("Invite only",
    e && h("div", { class: "card warn" }, ERRORS[e] ?? e),
    h("p", { class: "intro" }, "Instar is the reader for The Long Rot, MaggotClaw Games' novel."),
    h("div", { class: "card" },
      h("p", {}, `${me.project} is being written. Its chapters are read here by invited people only.`),
      me.mcg
        ? h("div", { class: "actions signin" },
            h("a", { class: "button primary", href: "/auth/mcg/start" }, "Sign in with MaggotClaw"),
            h("span", { class: "muted caption" }, "Uses your MaggotClaw account"))
        : h("p", { class: "muted" }, "Open the invitation link the author sent you."),
      h("p", { class: "muted" }, "Got an invitation link? Open it first; it signs you up. Not on the list yet? Sign in with your MaggotClaw account (or make one free on the next screen), then send your request on the page that follows. ",
        h("a", { href: "https://maggotclawgames.com/#/contact" }, "Ask the author →"))
    ),
    h("p", { class: "actions more" },
      h("a", { href: "https://maggotclawgames.com/the-long-rot/chapter-one/" }, "Not invited? Read Chapter One free →"),
      h("a", { href: "https://maggotclawgames.com/#/instar" }, "About Instar →"))
  );
}

// ---- request access (2026-10-22): signed in with MaggotClaw, not on the list yet ------------------

function requestPage() {
  const a = me.applicant ?? { status: "none" as const };
  const signOut = h("button", { class: "ghost", onclick: async () => { await api("/api/logout", { body: {} }); location.href = "/"; } }, "Sign out");
  const again = h("button", { onclick: async () => { me = await api<Me>("/api/me"); route(); } }, "Check again");
  if (a.status === "waiting") {
    return frame("Waiting for the author",
      h("div", { class: "card" },
        h("p", {}, `Your request to be ${a.role === "editor" ? "an editor" : "a reader"} of ${me.project} is waiting for the author.`),
        h("p", { class: "muted" }, `Sent ${a.at ? when(a.at) : ""} as "${a.name ?? ""}". When you're let in, signing in brings you straight to the book.`),
        a.note && h("p", { class: "muted" }, `Your note: ${a.note}`),
        h("p", { class: "actions" }, again, signOut)));
  }
  if (a.status === "turned_down") {
    return frame("Request turned down",
      h("div", { class: "card warn" },
        h("p", {}, `The author turned your request down.`),
        a.reason && h("p", {}, `The author's reason: ${a.reason}`),
        h("p", { class: "muted" }, "If you think that's a mistake, ask the author directly."),
        h("p", { class: "actions" }, signOut)));
  }
  const name = h("input", { type: "text", placeholder: "Your name, as you want the author to see it", maxlength: "60", autocomplete: "name" });
  const role = h("select", {}, h("option", { value: "reader" }, "reader - read the finished chapters"), h("option", { value: "editor" }, "editor - drafts, the Codex, propose changes"));
  const note = h("textarea", { rows: "4", maxlength: "500", placeholder: "A short note: who you are, why you'd like in (500 characters)" });
  const send = h("button", { class: "primary", onclick: async () => {
    send.setAttribute("disabled", "");
    try {
      await api("/api/request", { body: { name: name.value, role: role.value, note: note.value } });
      me = await api<Me>("/api/me"); route();
    } catch (err) { notice((err as Error).message); send.removeAttribute("disabled"); }
  } }, "Send request");
  frame("Request access",
    h("div", { class: "card" },
      h("p", {}, `You're signed in with your MaggotClaw account, but you're not on the list for ${me.project} yet. ${me.project} is being written and is read by invited people only - you can ask the author to let you in.`),
      h("label", {}, "Your name", name),
      h("label", {}, "What you'd like to be", role),
      h("label", {}, "Note to the author", note),
      h("p", { class: "actions" }, send, signOut),
      h("p", { class: "muted" }, "The author sees your name, the role you asked for and your note - not your MaggotClaw username.")));
}

async function invitation(code: string) {
  frame("Invitation", skeleton());
  try {
    const r = await api<{ ok: boolean; problem?: string; name?: string; role?: Role; mcg?: boolean }>("/api/invite/check", { body: { code } });
    if (!r.ok) return frame("Invitation", h("div", { class: "card warn" }, r.problem ?? "Not valid."));
    const what = r.role === "reader" ? "read it, have it read to you and leave comments"
      : r.role === "editor" ? "read every draft and the Codex, check chapters out and propose changes"
      : "run the whole book: people, approvals and the AI door";
    frame("Invitation",
      h("div", { class: "card" },
        h("p", {}, `Hello ${r.name}. You are invited to ${me.project} as `, h("strong", { class: "role" }, r.role ?? ""), `: ${what}.`),
        r.mcg
          ? h("p", {}, h("a", { class: "button primary", href: `/auth/mcg/start?invite=${encodeURIComponent(code)}` }, "Sign in with MaggotClaw to accept"))
          : h("p", {}, h("button", { class: "primary", onclick: async () => {
              try { await api("/api/invite/accept", { body: { code } }); location.href = "/"; } catch (err) { notice((err as Error).message); }
            } }, "Accept")),
        r.mcg && h("p", { class: "muted" }, "No MaggotClaw account yet? You can make one free on the next screen. One login for Tether, IMAGO and the games site too.")
      ));
  } catch (err) { frame("Invitation", errorBox(err)); }
}

// ---- chapters -------------------------------------------------------------------------------

async function chapters() {
  frame("Chapters", skeleton());
  try {
    const [list, status] = await Promise.all([
      api<Chapter[]>("/api/chapters"),
      api<{ lastSyncAt: string | null; waitingChanges: number }>("/api/status")
    ]);
    const cards = list.map((c) => h("article", { class: "card chapter" },
      h("div", { class: "chapter-head" },
        h("span", { class: "num" }, String(c.chapter).padStart(2, "0")),
        h("h2", {}, c.title),
        c.lockedBy && h("span", { class: "chip lock" }, `checked out by ${c.lockedBy}`),
        c.ready === false && h("span", { class: "chip" }, "not ready yet")),
      h("div", { class: "actions" },
        c.reader && h("a", { class: "button primary", href: `#/read/${c.chapter}` }, `Read${c.reader.version ? ` v${c.reader.version}` : ""}`),
        isEditor() && c.draft && h("a", { class: "button", href: `#/read/${c.chapter}?part=draft` }, `Draft v${c.draft.version ?? "?"}`),
        isEditor() && c.blueprint && h("a", { class: "button", href: `#/read/${c.chapter}?part=blueprint` }, `Blueprint v${c.blueprint.version ?? "?"}`),
        isEditor() && c.segments.length > 0 && h("span", { class: "muted" }, `${c.segments.length} segments`),
        isEditor() && h("a", { class: "button", href: `#/edit/${c.chapter}` }, "Work on it"))
    ));
    frame("Chapters",
      isOwner() && me.waitingRequests ? h("div", { class: "card request" }, `${me.waitingRequests} ${me.waitingRequests === 1 ? "person is" : "people are"} asking to be let in. `, h("a", { href: "#/people" }, "See the requests")) : null,
      isEditor() && h("p", { class: "muted" }, `Book last sent up from the author's PC: ${status.lastSyncAt ? when(Date.parse(status.lastSyncAt)) : "never"}.${status.waitingChanges ? ` ${status.waitingChanges} proposed change(s) waiting.` : ""}`),
      list.length ? h("div", { class: "grid" }, ...cards) : h("div", { class: "card" }, "No chapter is ready to read yet."),
      null);
  } catch (err) { frame("Chapters", errorBox(err)); }
}

// ---- read-aloud (the browser's own voices; nothing leaves the device) ------------------------

const speech = (() => {
  let queue: Segment[] = [];
  let at = 0;
  let playing = false;
  let onSentence: (i: number) => void = () => {};
  const synth = typeof speechSynthesis !== "undefined" ? speechSynthesis : null;
  const settings = () => ({ voice: localStorage.getItem("instar.voice") || "", rate: Number(localStorage.getItem("instar.rate") || 1) });
  // Each play/pause bumps the generation: cancel() fires the old utterance's
  // end/error events later, and those must not stop the new playback.
  let generation = 0;
  function speakNext() {
    if (!synth || !playing || at >= queue.length) { playing = false; onSentence(-1); return; }
    const mine = generation;
    const u = new SpeechSynthesisUtterance(queue[at].text);
    const { voice, rate } = settings();
    const v = synth.getVoices().find((x) => x.name === voice);
    if (v) u.voice = v;
    u.rate = rate;
    onSentence(at);
    u.onend = () => { if (mine === generation && playing) { at++; speakNext(); } };
    u.onerror = () => { if (mine === generation) { playing = false; onSentence(-1); } };
    synth.speak(u);
  }
  return {
    available: !!synth,
    voices: () => (synth ? synth.getVoices().filter((v) => v.lang.toLowerCase().startsWith("en")) : []),
    load(segments: Segment[], cb: (i: number) => void) { this.stop(); queue = segments; at = 0; onSentence = cb; },
    play(from?: number) { if (!synth) return; generation++; synth.cancel(); if (from != null) at = from; playing = true; speakNext(); },
    pause() { generation++; playing = false; synth?.cancel(); onSentence(-1); },
    stop() { generation++; playing = false; synth?.cancel(); at = 0; },
    get playing() { return playing; },
    get at() { return at; }
  };
})();

async function read(n: number, part: string, segment: string | null) {
  frame(`Chapter ${n}`, skeleton());
  let doc: ChapterText;
  try {
    doc = await api<ChapterText>(`/api/chapters/${n}?part=${encodeURIComponent(part)}${segment ? `&segment=${encodeURIComponent(segment)}` : ""}`);
  } catch (err) { return frame(`Chapter ${n}`, errorBox(err)); }

  const text = unwrapHardLines(doc.text);
  const segments = segmentDocument(text);
  const posKey = `instar.pos.${n}.${part}.${doc.version ?? ""}`;
  let selected = Number(localStorage.getItem(posKey) ?? -1);

  // Paragraphs of sentence spans.
  const spans: HTMLSpanElement[] = [];
  const body = h("div", { class: "prose" });
  let paragraph: HTMLParagraphElement | null = null;
  let lastParagraph = -1;
  segments.forEach((s, i) => {
    if (s.paragraphIndex !== lastParagraph) { paragraph = h("p"); body.append(paragraph); lastParagraph = s.paragraphIndex; }
    const span = h("span", { class: "s", "data-i": String(i), tabindex: "-1" }, s.text + " ");
    span.addEventListener("click", () => select(i));
    spans.push(span);
    paragraph!.append(span);
  });

  const commentBox = h("textarea", { rows: "3", maxlength: "4000", "aria-label": "Your comment", placeholder: "Leave a note for the author on the chosen sentence (or the whole chapter if none is chosen)" });
  const chosen = h("div", { class: "chosen muted" });
  function select(i: number) {
    spans[selected]?.classList.remove("picked");
    selected = i;
    spans[i]?.classList.add("picked");
    chosen.textContent = i >= 0 && segments[i] ? `On: "${segments[i].text.slice(0, 160)}${segments[i].text.length > 160 ? "..." : ""}"` : "On the whole chapter";
    if (i >= 0) localStorage.setItem(posKey, String(i));
  }

  const voiceSel = h("select", { "aria-label": "Voice" });
  const fillVoices = () => {
    const saved = localStorage.getItem("instar.voice") || "";
    voiceSel.replaceChildren(h("option", { value: "" }, "Default voice"), ...speech.voices().map((v) => h("option", { value: v.name, selected: v.name === saved }, v.name)));
  };
  fillVoices();
  if (typeof speechSynthesis !== "undefined") speechSynthesis.onvoiceschanged = fillVoices;
  voiceSel.addEventListener("change", () => localStorage.setItem("instar.voice", voiceSel.value));
  const rate = h("select", { "aria-label": "Speed" }, ...[0.8, 0.9, 1, 1.1, 1.25, 1.5].map((r) => h("option", { value: String(r), selected: String(r) === (localStorage.getItem("instar.rate") || "1") }, `${r}x`)));
  rate.addEventListener("change", () => localStorage.setItem("instar.rate", rate.value));
  const playBtn = h("button", { class: "primary" }, "Listen");
  playBtn.addEventListener("click", () => {
    if (speech.playing) { speech.pause(); playBtn.textContent = "Listen"; return; }
    speech.play(selected >= 0 ? selected : speech.at);
    playBtn.textContent = "Pause";
  });
  speech.load(segments, (i) => {
    document.querySelectorAll(".s.reading").forEach((el) => el.classList.remove("reading"));
    if (i < 0) { playBtn.textContent = "Listen"; return; }
    spans[i].classList.add("reading");
    spans[i].scrollIntoView({ block: "center", behavior: "smooth" });
    select(i);
  });

  const commentsList = h("div", { class: "comments" });
  async function loadComments() {
    try {
      const list = await api<Comment[]>(`/api/comments?chapter=${n}`);
      commentsList.replaceChildren(...(list.length ? list.map(commentView) : [h("p", { class: "muted" }, isEditor() ? "No comments on this chapter yet." : "You have not left a comment here yet.")]));
    } catch (err) { commentsList.replaceChildren(errorBox(err)); }
  }
  function commentView(c: Comment) {
    const answerBox = h("textarea", { rows: "2", "aria-label": "Answer to this comment", placeholder: "Answer" });
    return h("div", { class: "comment" },
      h("div", { class: "muted" }, `${c.byName} · ${when(c.at)}${c.version ? ` · v${c.version}` : ""}`),
      c.anchor && h("blockquote", { onclick: () => { if (c.sentence != null) { select(c.sentence); spans[c.sentence]?.scrollIntoView({ block: "center" }); } } }, c.anchor),
      h("p", {}, c.text),
      c.answer ? h("p", { class: "answer" }, `${c.answeredBy}: ${c.answer}`)
        : isEditor() && h("div", { class: "row" }, answerBox,
          h("button", { onclick: async () => { try { await api(`/api/comments/${c.id}`, { body: { answer: answerBox.value } }); loadComments(); } catch (err) { notice((err as Error).message); } } }, "Answer"),
          isEditor() && h("button", { class: "ghost", onclick: async () => { await api(`/api/comments/${c.id}`, { body: { hide: true } }); loadComments(); } }, "Hide"))
    );
  }

  const partName = part === "reader" ? "Reader Copy" : part === "draft" ? "Chapter Draft" : part === "blueprint" ? "Blueprint" : `Draft Segment ${segment}`;
  frame(`${String(n).padStart(2, "0")} // ${doc.title}`,
    h("div", { class: "meta muted" }, `${partName}${doc.version ? ` v${doc.version}` : ""}${doc.lockedBy ? ` · checked out by ${doc.lockedBy}` : ""}${doc.truncated ? " · shortened (very long)" : ""}`),
    h("div", { class: "toolbar" },
      speech.available ? playBtn : h("span", { class: "muted" }, "This browser cannot read aloud."),
      speech.available && voiceSel, speech.available && rate,
      h("button", { onclick: () => { speech.stop(); playBtn.textContent = "Listen"; select(-1); } }, "From the start"),
      isEditor() && h("a", { class: "button", href: `#/edit/${n}?part=${part}${segment ? `&segment=${segment}` : ""}` }, "Work on it")),
    h("article", { class: "reading" }, body),
    h("section", { class: "card" },
      h("h3", {}, "Comments"),
      chosen, commentBox,
      h("div", { class: "row" }, h("button", { class: "primary", onclick: async () => {
        try {
          await api("/api/comments", { body: { chapter: n, part, version: doc.version, sentence: selected >= 0 ? selected : null, anchor: selected >= 0 ? segments[selected]?.text : "", text: commentBox.value } });
          commentBox.value = ""; notice("Thank you - the author will see it.", "ok"); loadComments();
        } catch (err) { notice((err as Error).message); }
      } }, "Send comment")),
      commentsList)
  );
  if (selected >= 0 && spans[selected]) { select(selected); spans[selected].scrollIntoView({ block: "center" }); } else select(-1);
  loadComments();
}

// ---- the editor: check out, write, propose (never over the master) ---------------------------

async function edit(n: number, part: string, segment: string | null) {
  frame(`Work on chapter ${n}`, skeleton());
  const parts = await api<Chapter[]>("/api/chapters").then((l) => l.find((c) => c.chapter === n)).catch(() => undefined);
  // Not every chapter has every kind of file (chapter 2 has a blueprint and
  // segments but no draft): fall back to the first one it does have.
  const has = (p: string) => p === "segment" ? !!parts?.segments.some((s) => String(s.part) === segment) : !!parts?.[p as "reader" | "draft" | "blueprint"];
  if (parts && !has(part)) {
    const fallback = (["draft", "reader", "blueprint"] as const).find((p) => parts[p]);
    if (fallback) return edit(n, fallback, null);
    if (parts.segments.length) return edit(n, "segment", String(parts.segments[0].part));
  }
  let doc: ChapterText;
  try {
    doc = await api<ChapterText>(`/api/chapters/${n}?part=${encodeURIComponent(part)}${segment ? `&segment=${encodeURIComponent(segment)}` : ""}`);
  } catch (err) {
    return frame(`Work on chapter ${n}`, errorBox(err));
  }
  const mine = doc.lockedBy === me.person?.name;
  const pick = h("select", { "aria-label": "Which file" },
    parts?.reader && h("option", { value: "reader", selected: part === "reader" }, `Reader Copy v${parts.reader.version}`),
    parts?.draft && h("option", { value: "draft", selected: part === "draft" }, `Chapter Draft v${parts.draft.version}`),
    parts?.blueprint && h("option", { value: "blueprint", selected: part === "blueprint" }, `Blueprint v${parts.blueprint.version}`),
    ...(parts?.segments ?? []).map((s) => h("option", { value: `segment:${s.part}`, selected: part === "segment" && String(s.part) === segment }, `Segment ${s.part} v${s.version}`)));
  pick.addEventListener("change", () => {
    const [p, s] = pick.value.split(":");
    location.hash = `#/edit/${n}?part=${p}${s ? `&segment=${s}` : ""}`;
  });

  const lockLine = doc.lockedBy
    ? h("div", { class: `card ${mine ? "ok" : "warn"}` }, mine ? "You have this chapter checked out. Nobody else can propose changes to it until you check it in." : `Checked out by ${doc.lockedBy}. You can read it; changes wait until they check it in.`)
    : h("div", { class: "card" }, "Check the chapter out to work on it. One person (or AI) at a time.");

  const area = h("textarea", { class: "editor", "aria-label": "Chapter text", spellcheck: "true", readonly: !mine }, doc.text);
  const note = h("input", { type: "text", maxlength: "1000", "aria-label": "What changed and why", placeholder: "What changed and why (one line for the author)" });
  const canon = h("div", { class: "canon" }, h("p", { class: "muted" }, "Canon names appear here."));
  async function checkCanon() {
    try {
      const names = await api<Array<{ id: string; name: string; category: string; aliases: string[] }>>("/api/canon", { body: { text: area.value } });
      canon.replaceChildren(h("h3", {}, `Canon in this text (${names.length})`),
        ...(names.length ? names.map((e) => h("div", { class: "entity" }, h("span", { class: "chip" }, e.id), ` ${e.name}`, h("div", { class: "muted" }, e.category))) : [h("p", { class: "muted" }, "No ID Registry names found.")]));
    } catch (err) { canon.replaceChildren(errorBox(err)); }
  }
  const lookup = h("input", { type: "search", "aria-label": "Look up a name in the ID Registry", placeholder: "Look up a name in the ID Registry" });
  const lookupOut = h("div");
  lookup.addEventListener("change", async () => {
    const found = await api<Array<{ id: string; name: string; category: string; aliases: string[] }>>(`/api/registry?q=${encodeURIComponent(lookup.value)}`).catch(() => []);
    lookupOut.replaceChildren(...(found.length ? found.slice(0, 12).map((e) => h("div", { class: "entity" }, h("span", { class: "chip" }, e.id), ` ${e.name}`, e.aliases.length > 1 ? h("div", { class: "muted" }, e.aliases.join(" / ")) : null)) : [h("p", { class: "muted" }, "Not in the registry. New names need adding by the author.")]));
  });

  const actions = h("div", { class: "toolbar" },
    pick,
    !doc.lockedBy && h("button", { class: "primary", onclick: async () => { try { await api(`/api/chapters/${n}/checkout`, { body: {} }); edit(n, part, segment); } catch (err) { notice((err as Error).message); } } }, "Check out"),
    mine && h("button", { class: "primary", onclick: async () => {
      if (area.value === doc.text) return notice("Nothing has changed yet.");
      try {
        await api("/api/proposals", { body: { chapter: n, part, segment: segment == null ? undefined : Number(segment), text: area.value, note: note.value } });
        notice("Sent to the author as a proposed change. The book itself is unchanged until they approve it.", "ok");
      } catch (err) { notice((err as Error).message); }
    } }, "Propose this change"),
    mine && h("button", { onclick: async () => { try { await api(`/api/chapters/${n}/checkin`, { body: {} }); edit(n, part, segment); } catch (err) { notice((err as Error).message); } } }, "Check in"),
    doc.lockedBy && !mine && isOwner() && h("button", { class: "ghost", onclick: async () => {
      if (!confirm(`Take chapter ${n} back from ${doc.lockedBy}?`)) return;
      try { await api(`/api/chapters/${n}/checkin`, { body: { force: true } }); edit(n, part, segment); } catch (err) { notice((err as Error).message); }
    } }, "Take it back"),
    h("button", { onclick: checkCanon }, "Check canon"),
    h("a", { class: "button", href: `#/read/${n}?part=${part}${segment ? `&segment=${segment}` : ""}` }, "Read / listen"));

  frame(`Work on ${String(n).padStart(2, "0")} // ${doc.title}`,
    lockLine, actions,
    h("div", { class: "split" },
      h("div", {}, area, mine && note),
      h("aside", { class: "card side" }, canon, h("h3", {}, "Look up"), lookup, lookupOut)));
  checkCanon();
}

// ---- the Codex ---------------------------------------------------------------------------

async function codexList() {
  frame("Codex", skeleton());
  try {
    const list = await api<Array<{ key: string; number: number | null; title: string; version: string | null }>>("/api/codex");
    frame("Codex", h("p", { class: "muted" }, "The book's bible - newest version of each document."),
      h("div", { class: "list" }, ...list.map((e) => h("a", { class: "row-link", href: `#/codex/${e.key}` },
        h("span", { class: "num" }, e.number == null ? "--" : String(e.number).padStart(2, "0")), ` ${e.title}`, h("span", { class: "muted" }, e.version ? `  v${e.version}` : "")))));
  } catch (err) { frame("Codex", errorBox(err)); }
}

async function codexDoc(key: string) {
  try {
    const d = await api<{ title: string; version: string | null; text: string }>(`/api/codex/${encodeURIComponent(key)}`);
    frame(d.title, h("div", { class: "meta muted" }, `Codex${d.version ? ` v${d.version}` : ""}`), h("a", { class: "button", href: "#/codex" }, "Back to the Codex"), h("pre", { class: "doc" }, d.text));
  } catch (err) { frame("Codex", errorBox(err)); }
}

// ---- review: proposed changes and comments (the author) -------------------------------------

// A line diff, small enough to run in the page (LCS over paragraphs).
function diff(a: string, b: string): Array<{ kind: "same" | "del" | "add"; text: string }> {
  const x = a.split(/\n/), y = b.split(/\n/);
  if (x.length * y.length > 4_000_000) return [{ kind: "del", text: a }, { kind: "add", text: b }];
  const dp: Uint32Array[] = Array.from({ length: x.length + 1 }, () => new Uint32Array(y.length + 1));
  for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) dp[i][j] = x[i] === y[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out: Array<{ kind: "same" | "del" | "add"; text: string }> = [];
  let i = 0, j = 0;
  while (i < x.length && j < y.length) {
    if (x[i] === y[j]) { out.push({ kind: "same", text: x[i] }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) out.push({ kind: "del", text: x[i++] });
    else out.push({ kind: "add", text: y[j++] });
  }
  while (i < x.length) out.push({ kind: "del", text: x[i++] });
  while (j < y.length) out.push({ kind: "add", text: y[j++] });
  return out;
}

async function review() {
  frame("Proposed changes", skeleton());
  try {
    const [waiting, done, comments] = await Promise.all([
      api<Proposal[]>("/api/proposals?status=waiting"),
      api<Proposal[]>("/api/proposals"),
      api<Comment[]>("/api/comments")
    ]);
    const open = comments.filter((c) => !c.answer);
    const detail = h("div");
    const showProposal = async (p: Proposal) => {
      const full = await api<Proposal & { text: string; baseText: string | null }>(`/api/proposals/${p.id}`);
      const reason = h("input", { type: "text", "aria-label": "Reason for the writer (optional)", placeholder: "A line back to them (optional)" });
      const lines = diff(full.baseText ?? "", full.text).filter((d, i, all) => d.kind !== "same" || all[i - 1]?.kind !== "same" || all[i + 1]?.kind !== "same");
      detail.replaceChildren(h("section", { class: "card" },
        h("h3", {}, `Chapter ${p.chapter} ${p.part}${p.segment != null ? ` ${p.segment}` : ""} - by ${p.byName}`),
        h("p", { class: "muted" }, `Against ${p.baseFile}${p.baseVersion ? ` (v${p.baseVersion})` : ""} · ${when(p.at)}${p.note ? ` · "${p.note}"` : ""}`),
        h("div", { class: "diff" }, ...lines.map((d) => h("div", { class: `d-${d.kind}` }, (d.kind === "add" ? "+ " : d.kind === "del" ? "- " : "  ") + d.text))),
        p.status === "waiting" && h("div", { class: "toolbar" }, reason,
          h("button", { class: "primary", onclick: async () => { await api(`/api/proposals/${p.id}/decide`, { body: { decision: "approve", reason: reason.value } }); notice("Approved. Your PC picks it up into 04 Proposed Changes on the next sync; apply it in Instar.", "ok"); review(); } }, "Approve"),
          h("button", { onclick: async () => { await api(`/api/proposals/${p.id}/decide`, { body: { decision: "turn_down", reason: reason.value } }); review(); } }, "Turn down"))));
      detail.scrollIntoView({ behavior: "smooth" });
    };
    frame("Proposed changes",
      h("section", { class: "card" }, h("h3", {}, `Proposed changes waiting (${waiting.length})`),
        waiting.length ? h("div", { class: "list" }, ...waiting.map((p) => h("button", { class: "row-link", onclick: () => showProposal(p) }, `Chapter ${p.chapter} · ${p.part} · ${p.byName} · ${p.chars.toLocaleString()} characters · ${when(p.at)}`))) : h("p", { class: "muted" }, "Nothing waiting.")),
      detail,
      h("section", { class: "card" }, h("h3", {}, `Comments without an answer (${open.length})`),
        h("div", { class: "list" }, ...open.map((c) => h("a", { class: "row-link", href: `#/read/${c.chapter}` }, `Chapter ${c.chapter} · ${c.byName}: ${c.text.slice(0, 120)}`)))),
      h("section", { class: "card" }, h("h3", {}, "Decided"),
        h("div", { class: "list" }, ...done.filter((p) => p.status !== "waiting").slice(-30).reverse().map((p) => h("button", { class: "row-link", onclick: () => showProposal(p) }, `${p.status === "rejected" ? "Turned down" : p.status.charAt(0).toUpperCase() + p.status.slice(1)} · chapter ${p.chapter} · ${p.byName}${p.reason ? ` · ${p.reason}` : ""}`)))));
  } catch (err) { frame("Proposed changes", errorBox(err)); }
}

// ---- people, invitations, tokens (the author) ----------------------------------------------

// justMade: a link or token the server will never show again, kept on screen
// across the reload of the lists.
async function people(justMade?: { label: string; secret: string }) {
  frame("People", skeleton());
  try {
    const [d, rq] = await Promise.all([
      api<{ people: Array<{ id: string; name: string; role: Role; linked: boolean; lastSeenAt: number | null }>; invites: Array<{ id: string; name: string; role: Role; expiresAt: number }>; tokens: Array<{ id: string; name: string; kind: string; read?: string | null; requests?: boolean; lastUsedAt: number | null }>; waitingRequests?: number }>("/api/people"),
      api<{ waiting: AccessRequest[]; decided: AccessRequest[] }>("/api/requests")
    ]);
    me.waitingRequests = rq.waiting.length;
    const decide = async (r: AccessRequest, decision: "approve" | "turn_down", role: string, reason: string) => {
      try {
        await api(`/api/requests/${r.id}/decide`, { body: { decision, role, reason } });
        notice(decision === "approve" ? `${r.name} is in as ${role}.` : `Turned down ${r.name}.`, "ok");
        people();
      } catch (err) { notice((err as Error).message); }
    };
    const requestRows = rq.waiting.map((r) => {
      const sel = h("select", { "aria-label": `Let ${r.name} in as` }, ...(["reader", "editor", "owner"] as Role[]).map((x) => h("option", { value: x, selected: x === r.role }, x)));
      const why = h("input", { type: "text", "aria-label": `Reason for ${r.name} (optional)`, placeholder: "Reason (optional, they see it if turned down)", maxlength: "300" });
      return h("div", { class: "card request" },
        h("div", { class: "row" }, h("strong", {}, r.name), h("span", { class: "chip" }, `asks to be ${r.role}`), h("span", { class: "muted" }, when(r.at))),
        r.note ? h("p", { class: "note" }, r.note) : h("p", { class: "muted" }, "(no note)"),
        h("div", { class: "toolbar" }, h("span", { class: "muted" }, "Let in as"), sel,
          h("button", { class: "primary", onclick: () => decide(r, "approve", sel.value, "") }, "Approve"),
          why, h("button", { class: "ghost", onclick: () => { if (confirm(`Turn down ${r.name}?`)) decide(r, "turn_down", "", why.value); } }, "Turn down")));
    });
    const shown = h("div");
    if (justMade) shown.append(h("div", { class: "card ok" }, h("p", {}, `${justMade.label} - shown once, copy it now:`), h("code", { class: "secret" }, justMade.secret),
      h("button", { onclick: () => navigator.clipboard.writeText(justMade.secret).then(() => notice("Copied.", "ok")) }, "Copy")));
    const once = (label: string, secret: string) => people({ label, secret });
    const name = h("input", { type: "text", "aria-label": "Their name", placeholder: "Their name", maxlength: "60" });
    const role = h("select", { "aria-label": "Role" }, h("option", { value: "reader" }, "reader"), h("option", { value: "editor" }, "editor"), h("option", { value: "owner" }, "owner"));
    const days = h("select", { "aria-label": "Link valid for" }, ...[1, 3, 7, 14, 30].map((n) => h("option", { value: String(n), selected: n === 7 }, `${n} days`)));
    const tname = h("input", { type: "text", "aria-label": "Key name", placeholder: "Who uses it (Sam's Claude, Author's PC sync)", maxlength: "40" });
    const tkind = h("select", { "aria-label": "Key kind" }, h("option", { value: "ai-read:reader" }, "read-only AI key - finished chapters"), h("option", { value: "ai-read:editor" }, "read-only AI key - drafts and Codex too"), h("option", { value: "ai" }, "full AI key - may check out and propose"), h("option", { value: "sync" }, "sync key - the author's PC sends the book"));
    const tmay = h("input", { type: "checkbox", disabled: true }) as HTMLInputElement;
    // Only a full AI key may handle access requests: the box is off and greyed for every other kind.
    // Editor-level read key: say plainly what it opens before the key is made (Master Q2 C, 2026-12-06).
    const twarn = h("p", { class: "keywarn", role: "status", hidden: true }, "Careful, this key reads drafts and the Codex too, so it sees spoilers and unfinished chapters. Pick it only for an AI you trust with the whole book.");
    tkind.addEventListener("change", () => { tmay.disabled = tkind.value !== "ai"; if (tmay.disabled) tmay.checked = false; twarn.hidden = tkind.value !== "ai-read:editor"; });
    frame("People",
      shown,
      h("section", { class: "card" }, h("h3", {}, `Requests (${rq.waiting.length} waiting)`),
        h("p", { class: "muted" }, "People who signed in with a MaggotClaw account and asked to be let in. Approve adds them exactly like an accepted invitation; you can change the role first."),
        ...(requestRows.length ? requestRows : [h("p", { class: "muted" }, "No requests waiting.")]),
        rq.decided.length > 0 && h("details", {}, h("summary", {}, `Decided (${rq.decided.length})`),
          ...rq.decided.slice(0, 20).map((r) => h("div", { class: "row" }, h("strong", {}, r.name), h("span", { class: "chip" }, r.status === "approved" ? "approved" : "turned down"),
            h("span", { class: "muted" }, `asked to be ${r.role} · ${r.decidedBy ?? ""} ${r.decidedAt ? when(r.decidedAt) : ""}${r.reason ? ` · ${r.reason}` : ""}`))))),
      h("section", { class: "card" }, h("h3", {}, "Invite someone"),
        h("p", { class: "muted" }, "They get a link; they sign in with their MaggotClaw account (or make one) and are in. Readers see finished Reader Copies; editors also see drafts and the Codex and can propose changes."),
        h("div", { class: "toolbar" }, name, role, days, h("button", { class: "primary", onclick: async () => {
          try { const r = await api<{ link: string }>("/api/invites", { body: { name: name.value, role: role.value, days: Number(days.value) } }); once(`Invitation for ${name.value}`, r.link); } catch (err) { notice((err as Error).message); }
        } }, "Make link"))),
      h("section", { class: "card" }, h("h3", {}, `People (${d.people.length})`),
        h("div", { class: "list" }, ...d.people.map((p) => {
          const sel = h("select", { "aria-label": `Role of ${p.name}`, disabled: p.id === me.person?.id }, ...(["reader", "editor", "owner"] as Role[]).map((r) => h("option", { value: r, selected: r === p.role }, r)));
          sel.addEventListener("change", async () => { await api(`/api/people/${p.id}`, { body: { role: sel.value } }).catch((e) => notice(e.message)); });
          return h("div", { class: "row" }, h("strong", {}, p.name), sel, h("span", { class: "muted" }, `${p.linked ? "MaggotClaw account" : "link only"} · last seen ${p.lastSeenAt ? when(p.lastSeenAt) : "never"}`),
            p.id !== me.person?.id && h("button", { class: "ghost", onclick: async () => { if (confirm(`Remove ${p.name}?`)) { await api(`/api/people/${p.id}`, { body: { remove: true } }); people(); } } }, "Remove"));
        })),
        d.invites.length > 0 && h("div", {}, h("h3", {}, "Open invitations"), ...d.invites.map((i) => h("div", { class: "row" }, `${i.name} (${i.role}) until ${when(i.expiresAt)}`,
          h("button", { class: "ghost", onclick: async () => { await api(`/api/invites/${i.id}/cancel`, { body: {} }); people(); } }, "Cancel"))))),
      h("section", { class: "card" }, h("h3", {}, "Book sync key and older AI keys"),
        h("p", {}, "To give an AI access, use ", h("a", { href: "#/settings" }, "Settings, Give your AI access"), ". This part is for the key the author's PC uses to send the book up, and for AI keys made before Settings had it."),
        h("p", { class: "muted" }, `AI door: ${location.origin}/llms.txt tells AIs the way in. With a key, Markdown at ${location.origin}/ai/index.md or MCP at ${location.origin}/mcp, header "Authorization: Bearer <key>". A read-only key can only read, as a reader or as an editor. A full key can also check chapters out and propose changes, and you still approve every change.`),
        h("div", { class: "toolbar" }, tname, tkind,
          h("label", { class: "check", title: "Off unless you tick it. Lets this AI list and approve/turn down access requests on your word (never make an owner)." }, tmay, "may handle access requests"),
          h("button", { class: "primary", onclick: async () => {
          try { const [kind, readAs] = tkind.value.split(":"); const r = await api<{ token: string; kind: string }>("/api/tokens", { body: { name: tname.value, kind, readAs, requests: kind === "ai" && tmay.checked } }); once(`${r.kind === "ai-read" ? "Read-only AI key" : `${r.kind === "sync" ? "Sync" : "Full AI"} key`} for ${tname.value}`, r.token); } catch (err) { notice((err as Error).message); }
        } }, "Make key")),
        twarn,
        h("div", { class: "list" }, ...d.tokens.map((t) => h("div", { class: "row" }, h("strong", {}, t.name), h("span", { class: "chip" }, t.read === "editor" ? "read only, drafts and Codex too" : t.read === "paired" ? "read only (Settings)" : t.read ? "read only, finished chapters" : t.kind === "ai" ? "full AI key" : "sync key"), t.requests && h("span", { class: "chip" }, "handles access requests"), h("span", { class: "muted" }, `last used ${t.lastUsedAt ? when(t.lastUsedAt) : "never"}`),
          h("button", { class: "ghost", onclick: async () => { if (confirm(`Revoke ${t.name}?`)) { await api(`/api/tokens/${t.id}/revoke`, { body: {} }); people(); } } }, "Revoke key"))))));
  } catch (err) { frame("People", errorBox(err)); }
}

async function changeLog() {
  try {
    const rows = await api<Array<{ at: number; who: string; kind: string; action: string; detail: string }>>("/api/log");
    frame("Log", h("p", { class: "muted" }, "Everything people and AIs did on Web Instar, newest first."),
      h("div", { class: "list" }, ...rows.map((r) => h("div", { class: "row" }, h("span", { class: "muted" }, when(r.at)), h("span", { class: `chip ${r.kind}` }, r.kind), h("strong", {}, r.who), ` ${r.action} - ${r.detail}`))));
  } catch (err) { frame("Log", errorBox(err)); }
}

// ---- Settings: Give your AI access and Appearance (2026-12-06) ---------------------------------------
// A one-time code the AI trades for its own sign-in. Every AI is listed with its level, end date, log and an off switch.

interface SignIn { id: string; name: string; label: string | null; level: "full" | "read"; role: Role; for: string; createdAt: number; lastUsedAt: number | null; expiresAt: number | null; state: string; revokedAt: number | null; revokedBy: string | null; oldKey: boolean }
interface AiAccess { levels: Record<string, string>; codeMinutes: number; endDays: number[]; signins: SignIn[]; codes: Array<{ id: string; label: string; level: string; for: string; expiresAt: number }> }
interface NewCode { id: string; code: string; label: string; level: string; days: number | null; expiresAt: number }

const levelName = (l: string) => l === "read" ? "Read only" : "Full access";
const messageForAi = (code: string, minutes: number) =>
  `Connect to my Instar (${location.origin}). Read ${location.origin}/llms.txt, then trade this one-time code at ${location.origin}/ai/pair for your own sign-in within ${minutes} minutes. Code: ${code}`;

async function settings(justMade?: NewCode) {
  frame("Settings", skeleton());
  try {
    const d = await api<AiAccess>("/api/ai-access");
    const copy = (text: string, what: string) => navigator.clipboard.writeText(text).then(() => notice(`${what} copied.`, "ok"), () => notice("Copy did not work. Select the text and copy it yourself."));

    const made = justMade ? h("div", { class: "card ok", role: "status" },
      h("p", {}, h("strong", {}, `Code for "${justMade.label}", ${levelName(justMade.level).toLowerCase()}. `), `It is shown only now and works once, until ${when(justMade.expiresAt)}.`),
      h("code", { class: "secret" }, justMade.code),
      h("div", { class: "toolbar" },
        h("button", { class: "primary", onclick: () => copy(messageForAi(justMade.code, d.codeMinutes), "Message for your AI") }, "Copy message for your AI"),
        h("button", { onclick: () => copy(justMade.code, "Code") }, "Copy code only")),
      h("p", {}, "Paste the message into your chat with your AI. It does the rest.")) : null;

    const label = h("input", { type: "text", "aria-label": "Name for this AI", placeholder: "Name for this AI, e.g. Claude on my PC", maxlength: "40" });
    const level = h("select", { "aria-label": "How much it may do" },
      h("option", { value: "full", selected: true }, "Full access, it may do what you may do"),
      h("option", { value: "read" }, "Read only, it may read and change nothing"));
    const days = h("select", { "aria-label": "How long the sign-in lasts" },
      h("option", { value: "never", selected: true }, "Until I switch it off"),
      ...d.endDays.map((n) => h("option", { value: String(n) }, n === 1 ? "1 day" : n === 365 ? "1 year" : `${n} days`)));
    const make = h("button", { class: "primary", onclick: async () => {
      make.setAttribute("disabled", "");
      try { settings(await api<NewCode>("/api/ai-access/codes", { body: { label: label.value, level: level.value, days: days.value } })); }
      catch (err) { notice((err as Error).message); make.removeAttribute("disabled"); }
    } }, "Make a code");

    const act = async (path: string, done: string) => {
      try { const r = await api<NewCode | SignIn>(path, { body: {} }); notice(done, "ok"); settings("code" in r ? r : undefined); } catch (err) { notice((err as Error).message); }
    };
    const row = (s: SignIn) => {
      const logBox = h("div", { class: "ailog" });
      const working = s.state === "working";
      return h("div", { class: "card signin" },
        h("div", { class: "row" }, h("strong", {}, s.name),
          h("span", { class: "chip" }, levelName(s.level)),
          h("span", { class: `chip ${working ? "ai" : "lock"}` }, s.state),
          isOwner() && h("span", { class: "muted" }, `for ${s.for} (${s.role})`)),
        h("p", { class: "muted" }, [
          `Made ${when(s.createdAt)}`,
          `last used ${s.lastUsedAt ? when(s.lastUsedAt) : "never"}`,
          s.expiresAt ? `${working ? "ends" : "ended"} ${when(s.expiresAt)}` : "no end date",
          s.revokedAt ? `switched off ${when(s.revokedAt)}${s.revokedBy ? ` by ${s.revokedBy}` : ""}` : "",
          s.oldKey ? "older key made on People" : ""
        ].filter(Boolean).join(" · ")),
        h("div", { class: "toolbar" },
          h("button", { onclick: async () => {
            if (logBox.childElementCount) { logBox.replaceChildren(); return; }
            try {
              const rows = await api<Array<{ at: number; action: string; detail: string }>>(`/api/ai-access/${s.id}/log`);
              logBox.replaceChildren(rows.length ? h("div", { class: "list" }, ...rows.map((r) => h("div", { class: "row" }, h("span", { class: "muted" }, when(r.at)), h("strong", {}, r.action), ` ${r.detail}`))) : h("p", { class: "muted" }, "Nothing yet."));
            } catch (err) { notice((err as Error).message); }
          } }, "What it did"),
          working && h("button", { onclick: () => { if (confirm(`Switch "${s.name}" off and make a new code for it?`)) act(`/api/ai-access/${s.id}/new-code`, `"${s.name}" switched off. New code below.`); } }, "New code"),
          working && h("button", { class: "ghost", onclick: () => { if (confirm(`Switch "${s.name}" off? It stops at once.`)) act(`/api/ai-access/${s.id}/switch-off`, `"${s.name}" is switched off.`); } }, "Switch off")),
        logBox);
    };

    frame("Settings",
      made,
      h("section", { class: "card", id: "ai-access" }, h("h2", {}, "Give your AI access"),
        h("p", {}, "Let your AI (Claude, ChatGPT or another) work in Instar for you."),
        h("ol", { class: "steps" },
          h("li", {}, "Pick how much it may do and how long, then press Make a code."),
          h("li", {}, "Press Copy message for your AI and paste it into your chat with your AI."),
          h("li", {}, `Your AI trades the code for its own sign-in within ${d.codeMinutes} minutes. The code then stops working.`),
          h("li", {}, "Your AI shows up below. See what it did, or switch it off any time.")),
        h("p", { class: "muted" }, `${d.levels.full} ${d.levels.read} An AI never gets more than you have.`),
        h("div", { class: "toolbar" }, label, level, days, make)),
      d.codes.length > 0 && h("section", { class: "card" }, h("h3", {}, "Codes not used yet"),
        ...d.codes.map((c) => h("div", { class: "row" }, h("strong", {}, c.label), h("span", { class: "chip" }, levelName(c.level)), isOwner() && h("span", { class: "muted" }, `by ${c.for}`), h("span", { class: "muted" }, `works until ${when(c.expiresAt)}`),
          h("button", { class: "ghost", onclick: () => act(`/api/ai-access/codes/${c.id}/cancel`, "Code cancelled.") }, "Cancel")))),
      h("section", { class: "card" }, h("h3", {}, `Your AIs (${d.signins.filter((s) => s.state === "working").length} working)`),
        ...(d.signins.length ? d.signins.map(row) : [h("p", { class: "muted" }, "No AI has access yet.")])),
      appearance());
  } catch (err) { frame("Settings", errorBox(err), appearance()); }
}

// ---- router -------------------------------------------------------------------------------

async function route() {
  if (location.pathname === "/invite") return invitation(location.hash.replace(/^#/, ""));
  if (!me.person) return me.applicant ? requestPage() : signedOut();
  const [path, query] = (location.hash.replace(/^#/, "") || "/").split("?");
  const q = new URLSearchParams(query || "");
  let m: RegExpMatchArray | null;
  if ((m = path.match(/^\/read\/(\d+)$/))) return read(Number(m[1]), q.get("part") || "reader", q.get("segment"));
  if ((m = path.match(/^\/edit\/(\d+)$/)) && isEditor()) return edit(Number(m[1]), q.get("part") || "reader", q.get("segment"));
  if (path === "/codex" && isEditor()) return codexList();
  if ((m = path.match(/^\/codex\/([a-z0-9-]+)$/)) && isEditor()) return codexDoc(m[1]);
  if (path === "/review" && isOwner()) return review();
  if (path === "/people" && isOwner()) return people();
  if (path === "/log" && isOwner()) return changeLog();
  if (path === "/settings") return settings();
  // A page this person may not open, or one that does not exist, says so instead of a silent jump (2026-12-06 audit).
  if (path !== "/") setTimeout(() => notice(`That page (${path}) is not open to you, or it does not exist. Here are the chapters.`), 300);
  return chapters();
}

window.addEventListener("hashchange", route);
api<Me>("/api/me").then((m) => { me = m; route(); }).catch((err) => frame("Instar", errorBox(err)));
