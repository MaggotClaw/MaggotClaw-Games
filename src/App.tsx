import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { filesDirectConfigured, getDropboxCreds, LongRotMcpClient, setDropboxCreds } from "./mcp";
import { contentHash, segmentDocument, unwrapHardLines } from "./segmenter";
import { BrowserSpeechPlayer } from "./speech";
import { CommentRecorder } from "./recorder";
import { TalkScreen } from "./TalkScreen";
import { ProjectExplorer } from "./ProjectExplorer";
import { deleteComment, loadDocument, loadPosition, loadRecoverableComments, loadSavedComments, saveComment, saveDocument, savePosition } from "./storage";
import type { ConnectionSettings, DocumentRecord, ReaderComment, ProjectRole } from "./shared/types";
import { loadVoiceSettings, saveVoiceSettings, type VoiceSettings } from "./voiceSettings";
import { createConversationAdapter } from "./desktopConversation";
import { backupToVault, CHAPTER_WORD_TARGET, downloadProject, formatWorkspaceTime, initializeWorkspace, lastVaultBackup, openWorkspace, updateFromBookFolder, wordMeterLevel, workspaceStatus, type DownloadProgress, type VaultBackup, type WorkspaceStatus } from "./projectWorkspace";
import { canPerform, profileRole, realProfileRole, getViewAs, setViewAs, roleLabel, ROLE_ORDER, setProfileRole } from "./permissions";
import { decideAccessRequest, dismissAccessRequest, pendingRequests, submitAccessRequest, type AccessRequest } from "./accessRequests";
import { makeRequestCode, makeUnlockCode, parseRequestCode, parseUnlockCode, unlockMatchesProfile } from "./accessCodes";
import { fetchSharedReleases, isChapterUnlocked, loadUnlockedChapters, publishReleases, readerCopies, saveUnlockedChapters } from "./readerCopies";
import { listenForNativeSpeech, NativeTranscriptAssembler, startNativeDictation, stopNativeDictation } from "./nativeSpeech";
import { parseDoc, type ParsedDoc, type ProjectDocument } from "./projectDocs";
import { invoke } from "@tauri-apps/api/core";
import { UpdateChecker } from "./UpdateChecker";
import { ThemeSwitch, ThemeToggle } from "./theme";
import { ChatScreen } from "./ChatScreen";
import { getDiscordName, setDiscordName, getRequestWebhook, setRequestWebhook, isDiscordWebhook, requestWebhookConfigured, NO_WEBHOOK_MESSAGE, requestAnnouncement, sendRequestToDiscord, fetchDiscordRequests, postUnlockToDiscord, postUnlockDecline, postRoleGrant, fetchRoleGrants, markMessageHandled, discordReadingConfigured, getBotToken, setBotToken, getRequestsChannelId, setRequestsChannelId, getRelayChannelId, setRelayChannelId, messagingConnected, type DiscordRequestMessage } from "./discordLink";
import { checkProjectSync, syncNote } from "./startupSync";
import { ACCESS_LEVEL_LABELS, fetchSharedAccessMap, loadAccessMap, publishAccessMap, setFileAccess, type FileAccessMap } from "./fileAccess";
import { fetchSharedChapterFiles, loadChapterFiles, publishChapterFiles, setChapterFile, type ChapterFileMap } from "./chapterFiles";
import { changesFor, fetchSharedChangeLog, loadChangeLog, noteChange, KEPT_PER_FILE, type ChangeLogMap } from "./changeLog";
import { getNickname } from "./profileInfo";
import { downloadProjectViaLinks, fetchCatalog, getCatalogUrl, publishReaderLinks, readerLinksConfigured } from "./readerLinks";
import { loadPronunciations, savePronunciations, type Pronunciation } from "./pronunciation";
import { addListeningSeconds, listeningLine, loadListeningStats, recordChapterFinished } from "./listeningStats";
import { loadChapterQuestions, questionsForChapter, saveChapterQuestions } from "./chapterQuestions";
import { loadScheduledReleases, saveScheduledReleases } from "./readerCopies";
import { postRelayMessage } from "./discordLink";
import { latestProgressReports } from "./ChatScreen";
import { auditForAI, auditProse, humanMakerAllows, humanMakerNames, humanMakerSharedWithEveryEditor, setHumanMakerNames, LEGACY_EVERYONE, type AuditReport } from "./humanMaker";
import { OkGoButton } from "./OkGoButton";
import { applySettings, collectSettings, describeBundle } from "./settingsFile";
import { outstandingTasks, readerLinksPublished, setReaderLinksPublished, setSettingsBackedUp, setSharingWorks, settingsBackedUp, sharingWorks, tasksHeadline, type SetupTask } from "./setupTasks";
import { WalkthroughWindow } from "./WalkthroughWindow";
import { BEHAVIOUR_CHOICES, behaviourFile, behaviourPath, composeBehaviour, conflicts, labelOf, loadBehaviour, parseBehaviourFile, saveBehaviour, TOO_MANY, type BehaviourDraft } from "./aiBehaviour";
import { completeness, loadAnswers, newlyAsked, questionsFor, saveAnswers, unanswered, type ProfileAnswers } from "./profileQuestions";
import { chosenVoice, setChosenVoice, voiceByFile, voiceUrls, VOICES } from "./voices";
import { walkthroughsFor } from "./walkthrough";
import { WordDocument } from "./WordDocument";
import { PageExactDocument } from "./PageExactDocument";
import { loadPeople, parseProfileMessage, publishPeople, removePerson, savePeople, sortedPeople, upsertPerson, type Person } from "./people";
import { addFeedback, diagnosticsReport, FEEDBACK_AREAS, feedbackMessage, fetchArrivedFeedback, loadErrors, loadFeedback, loadUsage, markFeedbackSent, noteUsage, setShareDiagnostics, shareDiagnostics, watchForErrors, type ArrivedFeedback } from "./feedback";
import { activeProject, addProject, allProjects, applyActiveProject, isSafeDropboxRoot, isSafeProjectName, projectFolderFor, removeProject, setActiveProjectId, SHARED_FOLDER } from "./projects";
import {
  actionsPath, actionLog, claudeAccessOn, claudeInstructions, claudePointer, describeAction,
  handledIds, logAction, markHandled, needsOkGo, parseActions, setClaudeAccess,
  updateLogState, type ActionRecord, type ClaudeAction
} from "./claudeActions";
import { recordJoin } from "./contacts";
import { EMPTY_READER_PROFILE, hasProfilePin, isValidPin, loadReaderProfile, readerProfileSummary, saveReaderProfile, setNickname, setProfilePin, type ReaderProfile } from "./profileInfo";
import { ReadSelectionButton } from "./ReadSelectionButton";

type Screen = "profile" | "home" | "projects" | "project-workspace" | "project-explorer" | "project-zero" | "project-review" | "workspace-files" | "library" | "reader" | "settings" | "comment" | "comments" | "talk" | "voice-targets" | "dashboard" | "request-access" | "unlock" | "chat" | "directions" | "human-maker" | "claude-access" | "people" | "feedback" | "things-to-do";

function BrandLogo({ compact = false }: { compact?: boolean }) {
  return <img className={compact ? "brand-logo compact" : "brand-logo"} src="/maggotclaw-modern.png" alt="MaggotClaw Games" />;
}

// The hub banner: the MaggotClaw mark with the app version tucked in its corner.
function BannerWithVersion() {
  const [version, setVersion] = useState("");
  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) { setVersion("dev"); return; }
    void import("@tauri-apps/api/app").then(({ getVersion }) => getVersion()).then(setVersion).catch(() => undefined);
  }, []);
  return <div className="banner-block">
    <img className="brand-logo banner" src="/maggotclaw-modern.png" alt="MaggotClaw Games" />
    {version && <span className="banner-version">v{version}</span>}
  </div>;
}
const USER_ID = "primary-reader";
const DEMO_TEXT = `Chapter 1\n\nThe rain had worked at the roof all night. By morning, every board in the house seemed to remember it.\n\nSilas stood at the window and watched the road disappear into Mourning Bend. He had promised himself he would not go back. The promise felt thinner in daylight.`;
const defaultSettings: ConnectionSettings = {
  endpoint: "__TAURI_INTERNALS__" in window ? "http://127.0.0.1:3000/mcp" : "/mcp",
  bearerToken: ""
};

function getSettings(): ConnectionSettings {
  try {
    return { ...defaultSettings, ...JSON.parse(localStorage.getItem("long-rot-connection") || "{}") };
  } catch {
    return defaultSettings;
  }
}

// The Voice Companion runs in its own small window loaded with the "#companion"
// URL hash, so the main hub window stays open and visible behind it.
const WINDOW_HASH = typeof window !== "undefined" ? window.location.hash.replace(/^#/, "") : "";
// A chapter or file opened in its own window carries its path in the hash.
const DOC_WINDOW_PATH = WINDOW_HASH.startsWith("doc:") ? decodeURIComponent(WINDOW_HASH.slice(4)) : null;
const FILE_WINDOW_PATH = WINDOW_HASH.startsWith("file:") ? decodeURIComponent(WINDOW_HASH.slice(5)) : null;

function windowLabelFor(prefix: string, relative: string): string {
  let hash = 5381;
  for (let i = 0; i < relative.length; i += 1) hash = ((hash * 33) ^ relative.charCodeAt(i)) >>> 0;
  return prefix + "-" + hash.toString(36);
}

// Every chapter or file opens in its own window, so several can sit side by side.
export async function openContentWindow(kind: "doc" | "file", relative: string, title: string): Promise<void> {
  const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
  const label = windowLabelFor(kind, relative);
  const existing = await WebviewWindow.getByLabel(label);
  if (existing) {
    try { await existing.show(); await existing.setFocus(); } catch { /* ignore */ }
    return;
  }
  // eslint-disable-next-line no-new
  new WebviewWindow(label, {
    url: "index.html#" + kind + ":" + encodeURIComponent(relative),
    title,
    width: kind === "doc" ? 1000 : 900,
    height: 800,
    resizable: true,
    focus: true
  });
}

const IS_COMPANION_WINDOW =
  typeof window !== "undefined" && window.location.hash.replace(/^#/, "") === "companion";

// The OK GO button lives in its own small always-on-top window so it can float
// over Claude and be dragged anywhere on the screen.
const IS_OKGO_WINDOW =
  typeof window !== "undefined" && window.location.hash.replace(/^#/, "") === "okgo";

// "#walkthrough" opens the library; "#walkthrough:dropbox-sharing" opens that
// one guide straight away.
const WALK_HASH = typeof window !== "undefined" ? window.location.hash.replace(/^#/, "") : "";
const IS_WALK_WINDOW = WALK_HASH === "walkthrough" || WALK_HASH.startsWith("walkthrough:");
const WALK_GUIDE_ID = WALK_HASH.startsWith("walkthrough:") ? WALK_HASH.slice("walkthrough:".length) : "";

// Naming a guide opens that guide. Pressing Show Me on an alert should land on
// the one thing being asked for, not on a list to hunt through — the alert
// already knew which one it meant.
async function openWalkthroughWindow(guideId = ""): Promise<void> {
  const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
  const existing = await WebviewWindow.getByLabel("walkthrough");
  if (existing) {
    // An open window is showing something else; close it so the named guide
    // is what appears, rather than silently doing nothing.
    if (guideId) { try { await existing.close(); } catch { /* ignore */ } }
    else {
      try { await existing.show(); await existing.setFocus(); } catch { /* ignore */ }
      return;
    }
  }
  // eslint-disable-next-line no-new
  new WebviewWindow("walkthrough", {
    url: `index.html#walkthrough${guideId ? `:${guideId}` : ""}`,
    title: "Show Me How",
    width: 560, height: 500, resizable: true, decorations: false,
    transparent: true, shadow: false, alwaysOnTop: true, center: false, focus: true
  });
}

async function openOkGoWindow(): Promise<void> {
  const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
  const existing = await WebviewWindow.getByLabel("okgo");
  if (existing) {
    try { await existing.show(); await existing.setFocus(); } catch { /* ignore */ }
    return;
  }
  // eslint-disable-next-line no-new
  new WebviewWindow("okgo", {
    url: "index.html#okgo",
    title: "OK GO",
    width: 300,
    height: 104,
    resizable: true,
    decorations: false,
    transparent: true,
    shadow: false,
    alwaysOnTop: true,
    center: false,
    focus: true
  });
}

async function openCompanionWindow(restartForTarget = false): Promise<void> {
  try {
    const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
    const existing = await WebviewWindow.getByLabel("companion");
    if (existing) {
      if (restartForTarget) {
        // The bar reads its target when its webview starts. Recreate it after
        // a target choice so an already-open bar cannot keep talking to the
        // previously selected program.
        try { await existing.close(); } catch { /* ignore */ }
      } else {
        try { await existing.show(); await existing.setFocus(); } catch { /* ignore */ }
        return;
      }
    }
    const win = new WebviewWindow("companion", {
      url: "index.html#companion",
      title: "MaggotClaw Voice Companion",
      dragDropEnabled: false,
      width: 652,
      height: 92,
      resizable: true,
      decorations: false,
      transparent: true,
      shadow: false,
      alwaysOnTop: true,
      center: false,
      focus: true
    });
    await win.show();
    await win.setFocus();
  } catch (error) {
    console.error("Failed to open companion window:", error);
  }
}

// Discord runs inside the app in its own MaggotClaw window. The webview keeps
// its sign-in between launches, so after the first login it connects itself.
async function openDiscordWindow(): Promise<void> {
  const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
  const existing = await WebviewWindow.getByLabel("discord");
  if (existing) {
    try { await existing.show(); await existing.setFocus(); } catch { /* ignore */ }
    return;
  }
  // eslint-disable-next-line no-new
  new WebviewWindow("discord", {
    url: "https://discord.com/app",
    title: "MaggotClaw Messages",
    width: 1100,
    height: 780,
    resizable: true,
    focus: true
  });
}

async function closeCurrentWindow(): Promise<void> {
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  try { await getCurrentWindow().close(); } catch { /* ignore */ }
}

// From the companion window, hand settings back to the main hub window rather
// than shrinking or replacing anything: focus the hub, ask it to open Settings,
// then close the little bar.
async function requestMainSettingsFromCompanion(): Promise<void> {
  try {
    const { emit } = await import("@tauri-apps/api/event");
    await emit("mcg://open-settings");
  } catch { /* ignore */ }
  try {
    const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
    const main = await WebviewWindow.getByLabel("main");
    if (main) { await main.show(); await main.setFocus(); }
  } catch { /* ignore */ }
  await closeCurrentWindow();
}

export function App() {
  const [readerName, setReaderName] = useState(() => localStorage.getItem("long-rot-reader-name") || "");
  const [screen, setScreen] = useState<Screen>(() => localStorage.getItem("long-rot-reader-name") ? "home" : "profile");
  const [settings, setSettings] = useState<ConnectionSettings>(getSettings);
  const [document, setDocument] = useState<DocumentRecord | null>(null);
  const [segmentIndex, setSegmentIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  // The narrator speed a person chose at onboarding (or in Settings) follows
  // them into every chapter and every window.
  const [rate, setRate] = useState(() => {
    const saved = loadVoiceSettings(localStorage.getItem("long-rot-reader-name") || "local").speechRate;
    return [0.65, 0.8, 1, 1.2, 1.4].includes(saved) ? saved : 1;
  });
  const [status, setStatus] = useState("Ready");
  const [loading, setLoading] = useState(false);
  const [comment, setComment] = useState<ReaderComment | null>(null);
  const [recoverable, setRecoverable] = useState<ReaderComment | null>(null);
  const [savedComments, setSavedComments] = useState<ReaderComment[]>([]);
  const [liveTranscript, setLiveTranscript] = useState("");
  const [secondsRemaining, setSecondsRemaining] = useState(5);
  const [workspace, setWorkspace] = useState<WorkspaceStatus | null>(null);
  const [workspaceProgress, setWorkspaceProgress] = useState<DownloadProgress | null>(null);
  const [workspaceBusy, setWorkspaceBusy] = useState(false);
  const [vaultBackup, setVaultBackup] = useState<VaultBackup | null>(null);
  const [requests, setRequests] = useState<AccessRequest[]>(() => pendingRequests());
  const [requestCode, setRequestCode] = useState("");
  const [syncMessage, setSyncMessage] = useState("");
  const [discordWaiting, setDiscordWaiting] = useState(0);
  const [commentsSending, setCommentsSending] = useState(false);
  const [commentsNote, setCommentsNote] = useState("");
  const [sleepMinutes, setSleepMinutes] = useState(0);
  const [readerBarPosition, setReaderBarPosition] = useState<{ x: number; y: number } | null>(null);
  const [reactionFlash, setReactionFlash] = useState<{ color: string; ts: number } | null>(null);
  const [readerBarVisible, setReaderBarVisible] = useState(false);
  const barTimeout = useRef(0);
  const barDrag = useRef<{ active: boolean; offsetX: number; offsetY: number } | null>(null);
  const readerBarRef = useRef<HTMLDivElement>(null);
  const [claudeLog, setClaudeLog] = useState<ActionRecord[]>(actionLog);
  const [claudeOn, setClaudeOn] = useState(claudeAccessOn);
  const [behaviour, setBehaviour] = useState<BehaviourDraft>(loadBehaviour);
  const [behaviourNote, setBehaviourNote] = useState("");
  const [arrived, setArrived] = useState<ArrivedFeedback[]>([]);
  const [arrivedBusy, setArrivedBusy] = useState(false);
  const [arrivedNote, setArrivedNote] = useState("");
  // Two separate looks, taken while a reply is still arriving. They are kept
  // apart on purpose: the single button copied itself to the clipboard, so the
  // second press wiped the first and the pair had to be rescued by hand.
  const [inspectBusy, setInspectBusy] = useState<"" | "first" | "second">("");
  const [inspectFirst, setInspectFirst] = useState("");
  const [inspectSecond, setInspectSecond] = useState("");
  const [inspectSent, setInspectSent] = useState("");
  const [behaviourBusy, setBehaviourBusy] = useState(false);
  const [debugOutput, setDebugOutput] = useState<string[]>([]);
  const [debugBusy, setDebugBusy] = useState(false);
  // Which assistant the page is talking about. The behaviour rules are shared
  // by all of them; only what each one can actually DO differs.
  const [aiTarget, setAiTarget] = useState<"claude" | "codex" | "antigravity" | "current" | "chatgpt" | "grok">("claude");
  const [people, setPeople] = useState<Person[]>(() => sortedPeople(loadPeople()));
  const [peopleBusy, setPeopleBusy] = useState(false);
  const [feedbackArea, setFeedbackArea] = useState(FEEDBACK_AREAS[0]);
  const [feedbackKind, setFeedbackKind] = useState<"rating" | "idea" | "problem">("rating");
  const [feedbackRating, setFeedbackRating] = useState(5);
  const [feedbackText, setFeedbackText] = useState("");
  const [feedbackBusy, setFeedbackBusy] = useState(false);
  const [shareDiag, setShareDiag] = useState(shareDiagnostics);
  const [appVersion, setAppVersion] = useState("");
  const [projectList, setProjectList] = useState(allProjects);
  const [newProjectName, setNewProjectName] = useState("");
  const [newProjectRoot, setNewProjectRoot] = useState("");
  const sleepDeadline = useRef(0);
  const lastStopAt = useRef(0);
  const [shelf, setShelf] = useState<ParsedDoc[]>([]);
  const [readMyself, setReadMyself] = useState(false);
  // A chapter with no page-exact copy published yet falls back to the older
  // view rather than showing an error where the writing should be.
  const [noPageExact, setNoPageExact] = useState(false);
  const [unlockedChapters, setUnlockedChapters] = useState<number[]>(() => loadUnlockedChapters());
  const [docFailed, setDocFailed] = useState(false);
  const refreshRequests = useCallback(() => setRequests(pendingRequests()), []);
  // Every chapter gets a fresh look for its page-exact copy — one chapter
  // lacking it must not condemn the next one to the fallback.
  useEffect(() => { setNoPageExact(false); }, [document?.localPath]);

  useEffect(() => {
    if (screen !== "reader") return;
    const savedPosition = localStorage.getItem("reader-bar-position");
    if (savedPosition) {
      try { setReaderBarPosition(JSON.parse(savedPosition)); } catch { /* ignore */ }
    }
    const showBar = () => {
      setReaderBarVisible(true);
      clearTimeout(barTimeout.current);
      barTimeout.current = window.setTimeout(() => setReaderBarVisible(false), 6000);
    };
    const onMouseMove = (event: MouseEvent) => {
      const thresholdX = 260;
      const thresholdY = 200;
      if (
        event.clientX >= window.innerWidth - thresholdX &&
        event.clientY >= window.innerHeight - thresholdY
      ) {
        showBar();
        return;
      }
      if (!readerBarRef.current) return;
      const rect = readerBarRef.current.getBoundingClientRect();
      const proximity = 120;
      if (
        event.clientX >= rect.left - proximity &&
        event.clientX <= rect.right + proximity &&
        event.clientY >= rect.top - proximity &&
        event.clientY <= rect.bottom + proximity
      ) {
        showBar();
      }
    };
    const onMouseDown = (event: MouseEvent) => {
      if (!readerBarRef.current) return;
      const bar = readerBarRef.current;
      const target = event.target as HTMLElement | null;
      if (target && (target.closest("button") || target.closest("select") || target.closest("label"))) {
        return;
      }
      if (!bar.contains(target)) return;
      const rect = bar.getBoundingClientRect();
      barDrag.current = {
        active: true,
        offsetX: event.clientX - rect.left,
        offsetY: event.clientY - rect.top,
      };
      event.preventDefault();
    };
    const onMouseMoveDoc = (event: MouseEvent) => {
      if (!barDrag.current?.active) return;
      const x = event.clientX - barDrag.current.offsetX;
      const y = event.clientY - barDrag.current.offsetY;
      setReaderBarPosition({ x: Math.max(0, Math.min(window.innerWidth - 80, x)), y: Math.max(0, Math.min(window.innerHeight - 40, y)) });
    };
    const onMouseUp = () => {
      if (barDrag.current?.active) {
        barDrag.current = null;
        if (readerBarRef.current) {
          const rect = readerBarRef.current.getBoundingClientRect();
          localStorage.setItem("reader-bar-position", JSON.stringify({ x: rect.left, y: rect.top }));
        }
      }
    };
    window.document.addEventListener("mousemove", onMouseMove);
    window.document.addEventListener("mousedown", onMouseDown);
    window.document.addEventListener("mousemove", onMouseMoveDoc);
    window.document.addEventListener("mouseup", onMouseUp);
    showBar();
    return () => {
      window.document.removeEventListener("mousemove", onMouseMove);
      window.document.removeEventListener("mousedown", onMouseDown);
      window.document.removeEventListener("mousemove", onMouseMoveDoc);
      window.document.removeEventListener("mouseup", onMouseUp);
      clearTimeout(barTimeout.current);
    };
  }, [screen]);

  useEffect(() => {
    if (!reactionFlash) return;
    const timer = window.setTimeout(() => setReactionFlash(null), 2200);
    return () => window.clearTimeout(timer);
  }, [reactionFlash]);
  const startupRan = useRef(false);
  const settingsReturn = useRef<Screen>("home");
  const filesReturn = useRef<Screen>("project-workspace");
  // Comment dictation runs through the bundled Windows helper — the browser
  // speech engine does not exist inside the installed app.
  const commentDictation = useRef(new NativeTranscriptAssembler());
  const commentDictationActive = useRef(false);

  function openSettingsFrom(from: Screen) {
    settingsReturn.current = from;
    setScreen("settings");
  }

  // Back has to mean "where I actually came from". The file list is reachable
  // from the main screen and from inside the workspace, and sending everyone
  // to the workspace made the way out longer than the way in.
  function openFilesFrom(from: Screen) {
    filesReturn.current = from;
    setScreen("workspace-files");
  }

  function openVoiceTarget(target: VoiceSettings["target"]) {
    const current = loadVoiceSettings(readerName);
    saveVoiceSettings(readerName, { ...current, target });
    if ("__TAURI_INTERNALS__" in window) {
      // Keep the main hub visible and open the compact bar as its own window.
      setScreen("home");
      void openCompanionWindow(true);
    } else {
      // Browser development has no second OS window; fall back to embedded mode.
      setScreen("talk");
    }
  }
  const player = useRef(new BrowserSpeechPlayer());
  const recorder = useRef(new CommentRecorder());
  const silenceDeadline = useRef(0);
  const silenceAllowance = useRef(5);
  const finishing = useRef(false);
  const indexRef = useRef(0);
  const documentRef = useRef<DocumentRecord | null>(null);
  const client = useMemo(() => new LongRotMcpClient(settings), [settings]);
  const role = profileRole(readerName);
  // Sharing is switched on outside the app, in the Dropbox console. Asking
  // Dropbox directly is the only honest answer — a remembered flag goes stale
  // the moment the owner fixes it, and the app carries on telling him to do a
  // job he has already done.
  const [sharingChecked, setSharingChecked] = useState(sharingWorks);
  useEffect(() => {
    const creds = getDropboxCreds();
    if (!creds || !("__TAURI_INTERNALS__" in window)) return;
    void import("@tauri-apps/api/core")
      .then(({ invoke }) => invoke<boolean>("dropbox_sharing_available", { creds }))
      .then((available) => { setSharingWorks(available); setSharingChecked(available); })
      // Offline or rate-limited is not a definite no; leave what was remembered.
      .catch(() => undefined);
  }, []);
  const setupTasks = useMemo<SetupTask[]>(() => outstandingTasks({
    isOwner: canPerform(role, "manage"),
    hasProjectKeys: Boolean(getDropboxCreds()),
    sharingWorks: sharingChecked,
    readerLinksPublished: readerLinksPublished(),
    hasMessaging: messagingConnected(),
    hasCatalog: readerLinksConfigured(),
    filesDownloaded: workspace?.downloadedFiles ?? 0,
    releasedChapters: unlockedChapters.length,
    settingsBackedUp: settingsBackedUp(),
    peopleCount: people.length
  }), [role, workspace, unlockedChapters, people, sharingChecked]);

  useEffect(() => {
    indexRef.current = segmentIndex;
    if (!document) return;
    void savePosition({
      id: `${USER_ID}:${document.id}`,
      userId: USER_ID,
      documentId: document.id,
      segmentIndex,
      updatedAt: new Date().toISOString()
    });
  }, [document, segmentIndex]);

  useEffect(() => () => player.current.stop(), []);

  useEffect(() => {
    void loadRecoverableComments().then((items) => setRecoverable(items[0] || null));
  }, []);

  // Chapter window: load its document and land directly on the reading screen.
  useEffect(() => {
    if (!DOC_WINDOW_PATH || !("__TAURI_INTERNALS__" in window)) return;
    void (async () => {
      try {
        // Every window names its project before reading, so a chapter window
        // never looks in the wrong project's folder.
        await applyActiveProject();
        let content: string;
        let html: string | undefined;
        if (/docx$/i.test(DOC_WINDOW_PATH)) {
          const bytes = await invoke<number[]>("read_project_document_bytes", { localRelativePath: DOC_WINDOW_PATH });
          const buffer = new Uint8Array(bytes).buffer;
          const mammoth = await import("mammoth/mammoth.browser");
          content = (await mammoth.extractRawText({ arrayBuffer: buffer })).value.trim();
          html = (await mammoth.convertToHtml({ arrayBuffer: buffer })).value;
        } else {
          content = unwrapHardLines(await invoke<string>("read_project_document", { localRelativePath: DOC_WINDOW_PATH }));
        }
        const hash = await contentHash(content);
        await enterDocument({
          id: "local:" + DOC_WINDOW_PATH + ":" + hash,
          path: "local:" + DOC_WINDOW_PATH,
          name: DOC_WINDOW_PATH.split("/").pop() ?? DOC_WINDOW_PATH,
          content,
          html,
          localPath: DOC_WINDOW_PATH,
          contentHash: hash,
          segments: segmentDocument(content),
          retrievedAt: new Date().toISOString()
        });
      } catch {
        setDocFailed(true);
        setStatus("This chapter could not be opened.");
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The chapter shelf loads itself when Reader Mode opens, so it is never empty
  // waiting on a Refresh press.
  useEffect(() => {
    if (screen !== "library" || !("__TAURI_INTERNALS__" in window)) return;
    void refreshCopies();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screen]);

  // The Projects tile tells the truth about the workspace instead of a
  // hard-coded warning.
  useEffect(() => {
    // Also on the front page, so its "things left to set up" list is not
    // fooled into saying the book is missing before Projects was opened.
    if ((screen !== "projects" && screen !== "home") || !("__TAURI_INTERNALS__" in window)) return;
    void workspaceStatus().then(setWorkspace).catch(() => undefined);
  }, [screen]);

  // The main hub listens for the companion window's request to open Settings.
  useEffect(() => {
    if (IS_COMPANION_WINDOW || !("__TAURI_INTERNALS__" in window)) return;
    let unlisten: (() => void) | undefined;
    void import("@tauri-apps/api/event").then(({ listen }) =>
      listen("mcg://open-settings", () => openSettingsFrom("talk")).then((un) => { unlisten = un; })
    );
    return () => { if (unlisten) unlisten(); };
  }, []);

  // The guide window takes this window with it, step by step.
  useEffect(() => {
    if (IS_COMPANION_WINDOW || IS_OKGO_WINDOW || IS_WALK_WINDOW || !("__TAURI_INTERNALS__" in window)) return;
    let unlisten: (() => void) | undefined;
    void import("@tauri-apps/api/event").then(({ listen }) =>
      listen<string>("mcg://go-to-screen", (event) => {
        const wanted = event.payload as Screen;
        if (wanted === "settings") settingsReturn.current = "home";
        setScreen(wanted);
      }).then((un) => { unlisten = un; })
    );
    return () => { if (unlisten) unlisten(); };
  }, []);

  // Watch for problems, and keep a plain count of what gets used.
  useEffect(() => { watchForErrors(); }, []);
  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) { setAppVersion("dev"); return; }
    void import("@tauri-apps/api/app").then(({ getVersion }) => getVersion()).then(setAppVersion).catch(() => undefined);
  }, []);
  useEffect(() => { if (screen) noteUsage(screen); }, [screen]);

  // Startup checks in the main hub only: verify local files against Dropbox,
  // pull the shared chapter releases, and check for waiting Discord requests —
  // all quietly in the background. Nothing is downloaded or changed. Runs once
  // per session, including the session where someone just finished onboarding.
  useEffect(() => {
    if (IS_COMPANION_WINDOW || DOC_WINDOW_PATH || FILE_WINDOW_PATH || !("__TAURI_INTERNALS__" in window)) return;
    if (!readerName || startupRan.current) return;
    startupRan.current = true;
    void applyActiveProject();
    if (getDropboxCreds() || !readerLinksConfigured()) {
      void fetchSharedReleases(client).then((released) => { if (released) setUnlockedChapters(released); }).catch(() => undefined);
      void checkProjectSync(client).then((result) => setSyncMessage(syncNote(result))).catch(() => undefined);
    } else {
      // Link-based readers: the catalog carries the released-chapter list.
      void fetchCatalog().then((catalog) => { if (catalog?.released.length) setUnlockedChapters(catalog.released); }).catch(() => undefined);
    }
    if (canPerform(realProfileRole(readerName), "manage") && discordReadingConfigured()) {
      void fetchDiscordRequests().then((found) => setDiscordWaiting(found.length)).catch(() => undefined);
    } else if (messagingConnected()) {
      // Approved somewhere else? The app unlocks itself — nothing to copy.
      void fetchRoleGrants().then((grants) => {
        for (const grant of grants) {
          const payload = parseUnlockCode(grant.code);
          if (!payload || !unlockMatchesProfile(payload, readerName)) continue;
          if (ROLE_ORDER.indexOf(payload.role) <= ROLE_ORDER.indexOf(realProfileRole(readerName))) continue;
          setProfileRole(readerName, payload.role);
          setStatus(`MaggotClaw approved you — you are now ${roleLabel(payload.role)}. Everything new is unlocked.`);
          break;
        }
      }).catch(() => undefined);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readerName]);

  // ---- Claude's hands ------------------------------------------------------
  // Carry out one request. Anything that touches the book itself is not run
  // here — it is queued for OK GO by the poller below.
  const runClaudeAction = useCallback(async (action: ClaudeAction): Promise<string> => {
    switch (action.kind) {
      case "open_screen": {
        const allowed: Screen[] = ["home", "library", "reader", "settings", "projects", "project-workspace", "project-explorer", "human-maker", "chat", "dashboard", "comments", "workspace-files", "directions"];
        const wanted = action.screen as Screen;
        if (!allowed.includes(wanted)) throw new Error(`There is no screen called ${action.screen}.`);
        if (wanted === "settings") settingsReturn.current = "home";
        setScreen(wanted);
        return `Opened ${wanted}.`;
      }
      case "set_setting": {
        const current = loadVoiceSettings(readerName || "local");
        const numeric = ["speechRate", "silenceSeconds", "addSeconds"];
        const flags = ["readRepliesAutomatically", "listenAfterReading", "skipContentBoxes", "includeStoryContext"];
        if (numeric.includes(action.setting!)) {
          const value = Number(action.value);
          if (!Number.isFinite(value)) throw new Error("That setting needs a number.");
          saveVoiceSettings(readerName || "local", { ...current, [action.setting!]: value });
          if (action.setting === "speechRate") setRate(value);
        } else if (flags.includes(action.setting!)) {
          saveVoiceSettings(readerName || "local", { ...current, [action.setting!]: Boolean(action.value) });
        } else {
          throw new Error(`${action.setting} is not a setting Claude can change.`);
        }
        return `${action.setting} is now ${String(action.value)}.`;
      }
      case "add_pronunciation": {
        const next = [...loadPronunciations().filter((p) => p.say.toLowerCase() !== action.say!.toLowerCase()), { say: action.say!, as: action.as! }];
        savePronunciations(next);
        return `The narrator now says "${action.say}" as "${action.as}".`;
      }
      case "make_note": {
        const saved = await invoke<string>("save_idea_note", { content: action.text });
        return `Saved ${saved}.`;
      }
      case "new_file": {
        await invoke("write_workspace_file", { localRelativePath: action.path, content: action.text ?? "" });
        return `Wrote ${action.path}.`;
      }
      case "say": {
        player.current.speak(action.text!.slice(0, 2000), rate, () => undefined, () => undefined);
        return "Read aloud.";
      }
      case "move_file": {
        await invoke("move_workspace_file", { fromRelative: action.path, toRelative: action.to });
        return `Moved ${action.path} to ${action.to}.`;
      }
      case "release_chapters": {
        const next = [...new Set([...loadUnlockedChapters(), ...(action.chapters ?? [])])].sort((a, b) => a - b);
        saveUnlockedChapters(next);
        setUnlockedChapters(next);
        await publishReleases(client).catch(() => undefined);
        return `Released chapters ${next.join(", ")}.`;
      }
      case "propose_edit": {
        const original = await invoke<string>("read_project_document", { localRelativePath: action.path });
        if (!original.includes(action.find!)) throw new Error("That passage was not found in the file, so nothing was changed.");
        const updated = original.replace(action.find!, action.replace!);
        await invoke("write_workspace_file", { localRelativePath: `01 Originals/${action.path!.replace(/^01 Originals\//, "")}`, content: updated });
        return `Rewrote a passage in ${action.path}.`;
      }
      default:
        throw new Error("Claude asked for something this app does not know how to do.");
    }
  }, [readerName, rate, client]);

  // Watch Dropbox for Claude's action file.
  useEffect(() => {
    if (IS_COMPANION_WINDOW || IS_OKGO_WINDOW || DOC_WINDOW_PATH || FILE_WINDOW_PATH) return;
    if (!("__TAURI_INTERNALS__" in window) || !readerName) return;
    let stopped = false;
    const poll = async () => {
      if (stopped || !claudeAccessOn()) return;
      try {
        const actions = parseActions(await client.readText(actionsPath()));
        const handled = handledIds();
        for (const action of actions) {
          if (handled.has(action.id)) continue;
          markHandled(action.id);
          if (needsOkGo(action.kind)) {
            setClaudeLog(logAction(action, "waiting", "Waiting for your OK GO."));
            setStatus(`Claude is asking to ${describeAction(action).toLowerCase()} — press OK GO on the Claude screen.`);
            continue;
          }
          try {
            const note = await runClaudeAction(action);
            setClaudeLog(logAction(action, "done", note));
          } catch (error) {
            setClaudeLog(logAction(action, "failed", message(error)));
          }
        }
      } catch { /* no action file yet, or the bridge is off */ }
    };
    void poll();
    const timer = window.setInterval(() => { void poll(); }, 8000);
    return () => { stopped = true; window.clearInterval(timer); };
  }, [readerName, client, runClaudeAction]);

  // Listening stats tick while narration plays; the sleep timer watches the
  // same clock and puts the book down gently when time is up.
  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => {
      addListeningSeconds(readerName || "local", 5);
      if (sleepDeadline.current && Date.now() > sleepDeadline.current) {
        player.current.stop();
        setPlaying(false);
        sleepDeadline.current = 0;
        setSleepMinutes(0);
        setStatus("Sleep Timer — your place is saved. Goodnight.");
      }
    }, 5000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing]);

  // Comment dictation: the helper's words stream into the live transcript and
  // keep the silence countdown honest while a comment is being recorded.
  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    let unlisten: (() => void) | undefined;
    void listenForNativeSpeech((event) => {
      if (!commentDictationActive.current) return;
      const words = commentDictation.current.update(event);
      if (!words.trim()) return;
      setLiveTranscript(words);
      silenceDeadline.current = Date.now() + silenceAllowance.current * 1000;
    }).then((remove) => { unlisten = remove; });
    return () => { if (unlisten) unlisten(); };
  }, []);

  useEffect(() => {
    if (screen !== "comment" || comment?.status !== "recording") return;
    const timer = window.setInterval(() => {
      const remaining = Math.max(0, Math.ceil((silenceDeadline.current - Date.now()) / 1000));
      setSecondsRemaining(remaining);
      if (remaining === 0 && !finishing.current) void finishComment();
    }, 250);
    return () => window.clearInterval(timer);
  }, [screen, comment?.status]);

  // A finished chapter counts toward the listening stats and (with consent
  // wording shown at onboarding) tells the author how far this reader is.
  const reportProgress = useCallback((percent: number) => {
    const active = documentRef.current;
    if (!active || !readerName || !messagingConnected() || canPerform(profileRole(readerName), "manage")) return;
    const text = `${cleanTitle(active.name)} · ${Math.min(100, Math.max(0, Math.round(percent)))}%`;
    try {
      if (localStorage.getItem("mcg-progress-last") === text) return;
      localStorage.setItem("mcg-progress-last", text);
    } catch { /* ignore */ }
    void postRelayMessage({ room: "progress", author: readerName, text });
  }, [readerName]);

  const speakAt = useCallback((index: number, activeDocument = documentRef.current) => {
    if (!activeDocument || !activeDocument.segments[index]) {
      setPlaying(false);
      setStatus("Finished");
      if (activeDocument && activeDocument.segments.length > 0 && index >= activeDocument.segments.length) {
        recordChapterFinished(readerName || "local");
        reportProgress(100);
      }
      return;
    }
    setSegmentIndex(index);
    setPlaying(true);
    setStatus("Reading");
    player.current.speak(
      activeDocument.segments[index].text,
      rate,
      () => speakAt(indexRef.current + 1, activeDocument),
      () => {
        setPlaying(false);
        setStatus("Speech playback needs attention");
      }
    );
  }, [rate, readerName, reportProgress]);

  // The shelf is built from the downloaded local files, so reading works with no
  // Dropbox connection at all.
  async function refreshCopies() {
    setLoading(true);
    setStatus("Reading your local chapters…");
    try {
      const docs = await invoke<ProjectDocument[]>("list_project_documents");
      // Word files dropped into 01 Originals join the shelf as first-class
      // chapters (and outrank the plain-text copy of the same chapter).
      const wordFiles = await invoke<string[]>("list_workspace_docx").catch(() => [] as string[]);
      for (const relative of wordFiles) {
        docs.push({ dropboxPath: `local:${relative}`, localRelativePath: relative, revisionId: null, byteCount: 0, status: "downloaded" });
      }
      const shelf = readerCopies(docs, loadChapterFiles());
      setShelf(shelf);
      const open = shelf.filter((item) => isChapterUnlocked(item.chapter, role, unlockedChapters)).length;
      setStatus(shelf.length ? `${shelf.length} chapters · ${open} available to read` : "No chapters downloaded yet");
    } catch (error) {
      setStatus(`${message(error)} Nothing was changed.`);
    } finally {
      setLoading(false);
    }
  }

  async function openCopy(copy: ParsedDoc) {
    if (!isChapterUnlocked(copy.chapter, role, unlockedChapters)) {
      setStatus(`Chapter ${copy.chapter} is not released yet.`);
      return;
    }
    if ("__TAURI_INTERNALS__" in window) {
      void openContentWindow("doc", copy.doc.localRelativePath, copy.title.startsWith("Chapter") ? "Chapter " + copy.chapter : copy.title);
      return;
    }
    setLoading(true);
    setStatus("Opening chapter…");
    try {
      let content: string;
      let html: string | undefined;
      if (/\.docx$/i.test(copy.fileName)) {
        // The author's styled Word file: extract clean text for narration and
        // real formatting for the read-myself page.
        const bytes = await invoke<number[]>("read_project_document_bytes", { localRelativePath: copy.doc.localRelativePath });
        const buffer = new Uint8Array(bytes).buffer;
        const mammoth = await import("mammoth/mammoth.browser");
        content = (await mammoth.extractRawText({ arrayBuffer: buffer })).value.trim();
        html = (await mammoth.convertToHtml({ arrayBuffer: buffer })).value;
      } else {
        content = unwrapHardLines(await invoke<string>("read_project_document", { localRelativePath: copy.doc.localRelativePath }));
      }
      const hash = await contentHash(content);
      await enterDocument({
        id: `${copy.doc.dropboxPath}:${copy.doc.revisionId || hash}`,
        path: copy.doc.dropboxPath,
        name: copy.fileName,
        content,
        html,
        localPath: copy.doc.localRelativePath,
        contentHash: hash,
        segments: segmentDocument(content),
        retrievedAt: new Date().toISOString()
      });
    } catch (error) {
      setStatus(`${message(error)} Nothing was changed.`);
    } finally {
      setLoading(false);
    }
  }

  async function openDemo() {
    const hash = await contentHash(DEMO_TEXT);
    await enterDocument({
      id: `demo:${hash}`,
      path: "demo",
      name: "Sample Reader Copy",
      content: DEMO_TEXT,
      contentHash: hash,
      segments: segmentDocument(DEMO_TEXT),
      retrievedAt: new Date().toISOString()
    });
  }

  async function enterDocument(record: DocumentRecord) {
    const cached = await loadDocument(record.id);
    const chosen = cached || record;
    if (!cached) await saveDocument(record);
    const position = await loadPosition(USER_ID, chosen.id);
    documentRef.current = chosen;
    setDocument(chosen);
    // Audiobook-style resume: start one sentence back so the scene re-forms.
    const restored = Math.min(position?.segmentIndex || 0, Math.max(0, chosen.segments.length - 1));
    setSegmentIndex(Math.max(0, restored - (restored > 0 ? 1 : 0)));
    setStatus(position ? "Position restored — starting one sentence back for context" : "Ready to read");
    setScreen("reader");
  }

  function togglePlayback() {
    if (!document) return;
    if (playing && !player.current.paused) {
      player.current.pause();
      setPlaying(false);
      lastStopAt.current = Date.now();
      setStatus("Paused — position saved");
      return;
    }
    if (player.current.paused) {
      player.current.resume();
      setPlaying(true);
      setStatus("Reading");
      return;
    }
    // Coming back after a real break: step one sentence back so the thread of
    // the scene re-forms, the way audiobooks rewind a few seconds.
    const awayMinutes = lastStopAt.current ? (Date.now() - lastStopAt.current) / 60000 : 0;
    if (awayMinutes > 5 && segmentIndex > 0) {
      const from = segmentIndex - 1;
      setSegmentIndex(from);
      speakAt(from, document);
      return;
    }
    speakAt(segmentIndex, document);
  }

  function moveByParagraph(direction: number) {
    if (!document || !document.segments.length) return;
    const currentParagraph = document.segments[segmentIndex].paragraphIndex;
    let targetIndex = segmentIndex;
    if (direction < 0) {
      if (document.segments[segmentIndex].sentenceIndex > 0) {
        targetIndex = document.segments.findIndex((s) => s.paragraphIndex === currentParagraph && s.sentenceIndex === 0);
      } else {
        const prevParagraph = currentParagraph - 1;
        if (prevParagraph >= 0) {
          targetIndex = document.segments.findIndex((s) => s.paragraphIndex === prevParagraph && s.sentenceIndex === 0);
        }
      }
    } else {
      const nextParagraph = currentParagraph + 1;
      const nextParagraphSegments = document.segments.filter((s) => s.paragraphIndex === nextParagraph);
      if (nextParagraphSegments.length > 0) {
        targetIndex = document.segments.indexOf(nextParagraphSegments[0]);
      }
    }
    if (targetIndex >= 0 && targetIndex !== segmentIndex) {
      player.current.stop();
      setPlaying(false);
      setSegmentIndex(targetIndex);
      setStatus(direction < 0 ? "Jumped to paragraph start" : "Jumped to next paragraph");
    }
  }

  function restartChapter() {
    if (!document || !document.segments.length) return;
    player.current.stop();
    setPlaying(false);
    setSegmentIndex(0);
    setStatus("Chapter restarted from the beginning");
  }

  function closeReader() {
    if (document?.segments.length) {
      reportProgress(((segmentIndex + 1) / document.segments.length) * 100);
    }
    if (DOC_WINDOW_PATH) { void closeCurrentWindow(); return; }
    player.current.stop();
    setPlaying(false);
    lastStopAt.current = Date.now();
    documentRef.current = null;
    setDocument(null);
    setScreen("library");
    setStatus("Position saved on this device");
  }

  async function startComment(category = "General Comment") {
    if (!document || !document.segments.length) return;
    player.current.stop();
    setPlaying(false);
    const anchor = document.segments[segmentIndex];
    const now = new Date().toISOString();
    const draft: ReaderComment = {
      id: crypto.randomUUID(),
      userId: USER_ID,
      readerName,
      documentId: document.id,
      filePath: document.path,
      exactFilename: document.name,
      contentHash: document.contentHash,
      segmentIndex,
      paragraphIndex: anchor.paragraphIndex,
      sentenceIndex: anchor.sentenceIndex,
      charStart: anchor.charStart,
      charEnd: anchor.charEnd,
      anchorText: anchor.text,
      audio: null,
      audioMimeType: "",
      transcriptionOriginal: "",
      transcriptionConfirmed: "",
      category,
      status: "recording",
      silenceAllowanceSeconds: 5,
      createdAt: now,
      updatedAt: now
    };
    await saveComment(draft);
    setComment(draft);
    setRecoverable(draft);
    setLiveTranscript("");
    setSecondsRemaining(5);
    silenceAllowance.current = 5;
    silenceDeadline.current = Date.now() + 5000;
    setScreen("comment");
    try {
      const inApp = "__TAURI_INTERNALS__" in window;
      await recorder.current.start(
        () => { silenceDeadline.current = Date.now() + silenceAllowance.current * 1000; },
        setLiveTranscript,
        // The installed app has no browser speech engine; the bundled Windows
        // dictation helper transcribes instead.
        !inApp
      );
      if (inApp) {
        try {
          commentDictation.current.reset();
          commentDictationActive.current = true;
          await startNativeDictation();
        } catch {
          commentDictationActive.current = false;
        }
      }
      setStatus("Recording comment");
    } catch (error) {
      const failed = { ...draft, status: "confirming" as const, updatedAt: new Date().toISOString() };
      await saveComment(failed);
      setComment(failed);
      setStatus(`${message(error)} You can type the comment instead. Your reading position is safe.`);
    }
  }

  // One tap, no interruption: a reaction anchored to the current sentence,
  // saved as a comment with no audio, sent with the normal Submit.
  const emotionColors: Record<string, string> = {
    "Loved It": "#e879a8",
    Confused: "#ffd166",
    Scared: "#ff4d4d",
    Bored: "#7eb8da",
  };

  async function quickReaction(label: string) {
    if (!document || !document.segments.length) return;
    const anchor = document.segments[segmentIndex];
    const now = new Date().toISOString();
    await saveComment({
      id: crypto.randomUUID(),
      userId: USER_ID,
      readerName,
      documentId: document.id,
      filePath: document.path,
      exactFilename: document.name,
      contentHash: document.contentHash,
      segmentIndex,
      paragraphIndex: anchor.paragraphIndex,
      sentenceIndex: anchor.sentenceIndex,
      charStart: anchor.charStart,
      charEnd: anchor.charEnd,
      anchorText: anchor.text,
      audio: null,
      audioMimeType: "",
      transcriptionOriginal: label,
      transcriptionConfirmed: label,
      category: `Reaction — ${label}`,
      status: "saved",
      silenceAllowanceSeconds: 0,
      createdAt: now,
      updatedAt: now
    });
    setReactionFlash({ color: emotionColors[label] || "#ffffff", ts: Date.now() });
    setStatus(`${label} — noted right here. It goes to MaggotClaw with your next Submit.`);
  }

  async function finishComment() {
    if (!comment || finishing.current) return;
    finishing.current = true;
    try {
      if (commentDictationActive.current) {
        commentDictationActive.current = false;
        // A short beat lets the last spoken words arrive before stopping.
        await new Promise((resolve) => window.setTimeout(resolve, 250));
        await stopNativeDictation().catch(() => undefined);
      }
      const result = await recorder.current.stop();
      const transcription = result.transcription || liveTranscript;
      const updated: ReaderComment = {
        ...comment,
        audio: result.audio.size ? result.audio : comment.audio,
        audioMimeType: result.mimeType || comment.audioMimeType,
        transcriptionOriginal: transcription,
        transcriptionConfirmed: transcription,
        status: "confirming",
        updatedAt: new Date().toISOString()
      };
      await saveComment(updated);
      setComment(updated);
      setRecoverable(updated);
      setLiveTranscript(transcription);
      setStatus(result.audio.size ? "Recording saved on this device" : "Enter or confirm the comment text");
    } finally {
      finishing.current = false;
    }
  }

  async function addFiveSeconds() {
    if (!comment) return;
    const updated = {
      ...comment,
      silenceAllowanceSeconds: comment.silenceAllowanceSeconds + 5,
      updatedAt: new Date().toISOString()
    };
    silenceDeadline.current += 5000;
    silenceAllowance.current = updated.silenceAllowanceSeconds;
    setSecondsRemaining((value) => value + 5);
    setComment(updated);
    await saveComment(updated);
  }

  async function saveConfirmedComment() {
    if (!comment || !comment.transcriptionConfirmed.trim()) {
      setStatus("Please confirm the comment text before saving.");
      return;
    }
    const saved = { ...comment, status: "saved" as const, updatedAt: new Date().toISOString() };
    await saveComment(saved);
    setComment(null);
    setRecoverable(null);
    setScreen("reader");
    setStatus("Comment saved on this device — reading position preserved");
  }

  function updateCommentDraft(changes: Partial<ReaderComment>) {
    if (!comment) return;
    const updated = { ...comment, ...changes, updatedAt: new Date().toISOString() };
    setComment(updated);
    setRecoverable(updated);
    void saveComment(updated);
  }

  async function discardComment() {
    if (!comment) return;
    if (commentDictationActive.current) {
      commentDictationActive.current = false;
      void stopNativeDictation().catch(() => undefined);
    }
    recorder.current.cancel();
    await saveComment({ ...comment, status: "discarded", updatedAt: new Date().toISOString() });
    setComment(null);
    setRecoverable(null);
    setScreen(document ? "reader" : "library");
    setStatus("Comment discarded. No project file was changed.");
  }

  async function resumeRecoverable() {
    if (!recoverable) return;
    const cached = await loadDocument(recoverable.documentId);
    if (!cached) {
      setStatus("The comment is safe, but its Reader Copy is not available on this device.");
      return;
    }
    documentRef.current = cached;
    setDocument(cached);
    setSegmentIndex(recoverable.segmentIndex);
    setComment({ ...recoverable, status: "confirming" });
    setLiveTranscript(recoverable.transcriptionConfirmed || recoverable.transcriptionOriginal);
    setScreen("comment");
    setStatus("Recovered comment and reading position");
  }

  function saveSettings(next: ConnectionSettings) {
    localStorage.setItem("long-rot-connection", JSON.stringify(next));
    setSettings(next);
    // Return to wherever Settings was opened from — Save and Cancel agree.
    setScreen(settingsReturn.current);
    setStatus("Settings saved on this device");
  }

  function saveProfile(info: { name: string; discordName?: string; wantedRole?: ProjectRole; nickname?: string; pin?: string; readingSpeed?: number; details?: ReaderProfile }) {
    const clean = info.name.trim();
    if (!clean) return;
    const discordName = info.discordName ?? "";
    const wantedRole = info.wantedRole ?? "reader";
    localStorage.setItem("long-rot-reader-name", clean);
    if (discordName.trim()) setDiscordName(clean, discordName);
    if (info.nickname?.trim()) setNickname(clean, info.nickname);
    // Their answers stay on their machine, and go to the author once so he
    // knows who is reading his book.
    if (info.details) {
      const known = loadReaderProfile(clean);
      saveReaderProfile(clean, info.details);
      const changed = JSON.stringify(known) !== JSON.stringify(info.details);
      if (changed && Object.values(info.details).some((value) => value.trim())) {
        void sendRequestToDiscord(readerProfileSummary(clean, roleLabel(wantedRole), info.details));
      }
    }
    if (info.pin && isValidPin(info.pin)) void setProfilePin(clean, info.pin);
    if (info.readingSpeed) {
      const voiceNow = loadVoiceSettings(clean);
      saveVoiceSettings(clean, { ...voiceNow, speechRate: info.readingSpeed });
    }
    setReaderName(clean);
    const startingRole = profileRole(clean);
    // Anything above the starting role becomes a request to the owner.
    if (ROLE_ORDER.indexOf(wantedRole) > ROLE_ORDER.indexOf(startingRole) && wantedRole !== "administrator") {
      submitAccessRequest({ name: clean, currentRole: startingRole, requestedRole: wantedRole, reason: "Chosen during onboarding" });
      refreshRequests();
      const code = makeRequestCode({ name: clean, currentRole: startingRole, requestedRole: wantedRole, reason: "Chosen during onboarding" });
      void sendRequestToDiscord(requestAnnouncement({
        name: clean, discordName: discordName.trim(), currentRole: roleLabel(startingRole),
        requestedRole: roleLabel(wantedRole), reason: "Chosen during onboarding", code
      })).then((sent) => {
        if (sent) {
          setScreen("home");
          setStatus("Your request was sent to the owner. You can read while you wait.");
        } else {
          setRequestCode(code);
          setScreen("request-access");
        }
      });
      return;
    }
    setScreen("home");
    setStatus(`Welcome, ${clean}`);
  }

  async function openSavedComments() {
    setSavedComments((await loadSavedComments()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
    setScreen("comments");
  }

  async function openProjects() {
    // Projects is the working area. A reader is told plainly why the door is
    // shut and offered the way through it, rather than being silently moved.
    if (!canPerform(role, "review")) {
      if (window.confirm("Projects is the working area — editing the book needs the owner's approval.\n\nWould you like to ask MaggotClaw for access now?")) {
        setRequestCode("");
        setScreen("request-access");
      }
      return;
    }
    setScreen("projects");
  }

  function openDashboard() {
    refreshRequests();
    setScreen("dashboard");
  }

  function decideRequest(id: string, approve: boolean) {
    const request = requests.find((r) => r.id === id);
    decideAccessRequest(id, approve, readerName);
    // An approved person becomes (or updates) a messaging contact, so their
    // name can appear under Direct Messages at the right level.
    if (approve && request) recordJoin(request.name, "", request.requestedRole);
    refreshRequests();
    setStatus(approve ? "Access granted. The reader's role has been raised." : "Request denied. Nothing was changed for that reader.");
  }

  // The X: set aside, not decided. Nothing goes back to the person; if they ask
  // again the fresh request replaces this one and reappears here.
  function dismissRequest(id: string) {
    dismissAccessRequest(id);
    refreshRequests();
    setStatus("Set aside. Nobody was told — it returns if they ask again.");
  }

  function sendAccessRequest(requestedRole: ProjectRole, reason: string) {
    submitAccessRequest({ name: readerName, currentRole: role, requestedRole, reason });
    refreshRequests();
    const code = makeRequestCode({ name: readerName, currentRole: role, requestedRole, reason });
    // Discord carries the request straight to the owner when the webhook is
    // configured; the copy/paste code remains the fallback path.
    void sendRequestToDiscord(requestAnnouncement({
      name: readerName, discordName: getDiscordName(readerName), currentRole: roleLabel(role),
      requestedRole: roleLabel(requestedRole), reason, code
    })).then((sent) => {
      if (sent) {
        setScreen("home");
        setStatus("Your request was sent to the owner. You can keep reading while you wait.");
      } else {
        setRequestCode(code);
      }
    });
  }

  // Applies an unlock code the owner sent back. The code names its recipient, so
  // it only works for the profile it was granted to.
  function redeemUnlockCode(code: string): string {
    const payload = parseUnlockCode(code);
    if (!payload) return "That unlock code was not recognised. Check it was copied in full.";
    if (!unlockMatchesProfile(payload, readerName)) return `That unlock code was issued to ${payload.name}, not ${readerName}.`;
    setProfileRole(readerName, payload.role);
    // Approvals can carry the team messaging connection along for free.
    if (payload.messaging) {
      setBotToken(payload.messaging.botToken);
      setRelayChannelId(payload.messaging.channelId);
    }
    setScreen("home");
    setStatus(`Access granted. You are now ${roleLabel(payload.role)}.${payload.messaging ? " Team messaging is connected." : ""}`);
    return "";
  }

  // The owner pressing Upload Approved IS the OK GO: everything sitting in
  // 05 Approved Uploads goes to Dropbox, then moves to 06 Exports/Uploaded.
  async function uploadApproved() {
    setWorkspaceBusy(true);
    try {
      const files = await invoke<string[]>("list_approved_uploads");
      if (!files.length) { setStatus("Nothing is waiting in 05 Approved Uploads."); return; }
      let sent = 0;
      const failures: string[] = [];
      for (const relative of files) {
        try {
          const content = await invoke<string>("read_approved_upload", { localRelativePath: relative });
          const dropboxPath = `${activeProject().dropboxRoot}/${relative}`;
          await client.writeText(dropboxPath, content);
          await invoke("archive_approved_upload", { localRelativePath: relative });
          // The log writes itself from who is signed in — nobody is asked to
          // explain a change they just made.
          await noteChange(client, dropboxPath, readerName);
          sent += 1;
          setStatus(`Uploaded ${relative} (${sent}/${files.length})`);
        } catch (error) {
          failures.push(`${relative}: ${message(error)}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      setStatus(failures.length
        ? `Uploaded ${sent} of ${files.length}. Problems: ${failures[0]}`
        : `Uploaded ${sent} file${sent === 1 ? "" : "s"} to Dropbox and archived them under 06 Exports/Uploaded.`);
    } catch (error) {
      setStatus(`${message(error)} Nothing was changed.`);
    } finally {
      setWorkspaceBusy(false);
    }
  }

  async function openLongRotWorkspace() {
    setScreen("project-workspace");
    void lastVaultBackup().then(setVaultBackup).catch(() => undefined);
    try {
      setWorkspace(await workspaceStatus());
    } catch (error) {
      setStatus(message(error));
    }
  }

  async function prepareWorkspace() {
    setWorkspaceBusy(true);
    try {
      const result = await initializeWorkspace();
      setWorkspace(result);
      setStatus("Local project workspace is ready. Nothing stored was touched.");
    } catch (error) {
      setStatus(message(error));
    } finally {
      setWorkspaceBusy(false);
    }
  }

  async function downloadWorkspace() {
    setWorkspaceBusy(true);
    setWorkspaceProgress(null);
    try {
      // A project with a book folder on this computer reads that folder;
      // Dropbox has been empty since 2026-08-26.
      const folder = activeProject().localFolder;
      if (folder) {
        const local = await updateFromBookFolder(folder, setWorkspaceProgress);
        setWorkspace(await workspaceStatus());
        setStatus(`${local.stage} Your book folder was not changed.`);
        return;
      }
      // With keys, talk to Dropbox (or the bridge) directly; without keys, a
      // reader's machine downloads through its no-secrets catalog links.
      const result = getDropboxCreds() || !readerLinksConfigured()
        ? await downloadProject(client, role, setWorkspaceProgress)
        : await downloadProjectViaLinks(role, setWorkspaceProgress);
      setWorkspace(await workspaceStatus());
      setStatus(`${result.stage} Dropbox was not changed.`);
    } catch (error) {
      setStatus(`${message(error)} Dropbox was not changed.`);
    } finally {
      setWorkspaceBusy(false);
    }
  }

  // Only ever run by the Backup button: there is no schedule.
  async function backUpToVault() {
    const folder = activeProject().localFolder;
    if (!folder) return;
    setWorkspaceBusy(true);
    setStatus("Backing up to the VaultMag drive…");
    try {
      const result = await backupToVault(folder, JSON.stringify(collectSettings(), null, 1));
      setVaultBackup(result);
      const snapshot = result.snapshot ? `New snapshot: ${result.snapshot}.` : "Nothing changed since the last backup, so no new snapshot.";
      const before = result.history?.at(-1)?.totalWords;
      const growth = before === undefined ? "" : ` (${result.totalWords! - before >= 0 ? "+" : ""}${(result.totalWords! - before).toLocaleString()} since the last backup)`;
      setStatus(`Backed up to D:\\Instar Backup: ${result.files} files checked, ${result.copied} copied. ${snapshot} Book: ${(result.totalWords ?? 0).toLocaleString()} words${growth}. Your book folder was not changed.`);
    } catch (error) {
      setStatus(`${message(error)} Your book folder was not changed.`);
    } finally {
      setWorkspaceBusy(false);
    }
  }

  function exportComments() {
    const records = savedComments.map(({ audio: _audio, ...record }) => ({
      ...record,
      audioPreservedOnThisDevice: Boolean(_audio?.size)
    }));
    const blob = new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), comments: records }, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = window.document.createElement("a");
    anchor.href = url;
    anchor.download = `the-long-rot-comments-${new Date().toISOString().slice(0, 10)}.json`;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  // A chapter window is only ever a chapter: while it loads (or if it fails)
  // it shows a simple message, never a second copy of the whole hub.
  if (DOC_WINDOW_PATH && !document) {
    return <main className="app-shell">
      <header className="topbar"><button className="text-button" onClick={() => { void closeCurrentWindow(); }}>← Close</button><span className="eyebrow">{activeProject().name}</span></header>
      <section className="empty-state" style={{ marginTop: 40 }}>
        <strong>{docFailed ? "This chapter could not be opened." : "Opening chapter…"}</strong>
        <p>{docFailed ? "The file may have moved or been renamed. Close this window and refresh the shelf." : "One moment."}</p>
      </section>
    </main>;
  }

  if (FILE_WINDOW_PATH) {
    return <FileWindow relative={FILE_WINDOW_PATH} />;
  }

  if (IS_WALK_WINDOW) {
    return <WalkthroughWindow isOwner={canPerform(realProfileRole(readerName), "manage")} startWith={WALK_GUIDE_ID} onClose={() => { void closeCurrentWindow(); }} />;
  }

  if (IS_OKGO_WINDOW) {
    return <OkGoButton readerName={readerName || "Reader"} onClose={() => { void closeCurrentWindow(); }} />;
  }

  if (IS_COMPANION_WINDOW) {
    // This window shows only the compact voice bar; the hub lives in its own window.
    return <TalkScreen
      readerName={readerName || "Reader"}
      companion
      onBack={() => { void closeCurrentWindow(); }}
      onSettings={() => { void requestMainSettingsFromCompanion(); }}
    />;
  }

  if (screen === "profile") {
    return <Profile initial={readerName} role={role} onContinue={saveProfile} onCancel={readerName ? () => setScreen("home") : undefined} />;
  }

  if (screen === "talk") {
    return <TalkScreen readerName={readerName} onBack={() => setScreen("voice-targets")} onSettings={() => { localStorage.removeItem("long-rot-companion-active"); openSettingsFrom("talk"); }} />;
  }

  if (screen === "settings") {
    return <Settings initial={settings} voiceOnly={settingsReturn.current === "voice-targets" || settingsReturn.current === "talk"} onSave={saveSettings} onCancel={() => setScreen(settingsReturn.current)} onRequestAccess={() => { setRequestCode(""); setScreen("request-access"); }} onEnterCode={() => setScreen("unlock")} onProfile={() => setScreen("profile")} />;
  }

  if (screen === "request-access") {
    return <RequestAccess role={role} code={requestCode} webhookSet={requestWebhookConfigured()} onSend={sendAccessRequest} onCancel={() => { setRequestCode(""); setScreen("home"); }} />;
  }

  if (screen === "unlock") {
    return <RedeemUnlock name={readerName} onRedeem={redeemUnlockCode} onCancel={() => setScreen("home")} />;
  }

  if (screen === "dashboard") {
    return <OwnerDashboard requests={requests} onDecide={decideRequest} onDismiss={dismissRequest} onBack={() => setScreen("home")} client={client} onReleasesChanged={setUnlockedChapters} onProfile={() => setScreen("profile")} />;
  }

  if (screen === "chat") {
    return <ChatScreen role={role} name={readerName} onBack={() => setScreen("home")} onProfile={() => setScreen("profile")} onOpenDiscord={() => { void openDiscordWindow(); }} />;
  }

  if (screen === "directions") {
    return <main className="app-shell directions-shell">
      <header className="topbar"><button className="text-button" onClick={() => setScreen("home")}>← Back</button><span className="eyebrow">Directions</span><button className="who-chip" onClick={() => setScreen("profile")} title="Your profile">{readerName} · {roleLabel(role)}</button></header>
      {/* Every guide, always — including the ones already done. The main screen
          only ever offers what still needs doing, so this is where you come to
          redo something or see how a part works before you need it. */}

      <section className="directions-grid">
        <article><h2>Reader Mode</h2><p>The book itself. Pick a chapter, then choose Narrated (she reads to you, sentence by sentence) or Read myself (a normal book page). Locked chapters are not released yet. Press Comment while reading to record a note tied to the exact sentence.</p><button className="guide-link" onClick={() => { void openWalkthroughWindow("reader-start"); }}>Show Me →</button></article>
        <article><h2>Projects</h2><p>The working side. Open a project to see its workspace: Explore Files browses every chapter and codex, Chapters shows what is finished, Codex is the story brain, and the search finds every mention of anything. Update From Book Folder brings in everything from the book's folder on your desktop.</p><button className="guide-link" onClick={() => { void openWalkthroughWindow("projects-tour"); }}>Show Me →</button></article>
        <article><h2>Messages</h2><p>Rooms for readers, editors, and the author. Post in a room, or open the full Messages window (Discord) for voice calls. Access requests also land there for the owner.</p><button className="guide-link" onClick={() => { void openWalkthroughWindow("messages-tour"); }}>Show Me →</button></article>
        <article><h2>Requesting more access</h2><p>Everyone starts as a Reader. Request access sends your ask to the owner; when approved you get an unlock code — paste it under Enter unlock code and your new role is live.</p><button className="guide-link" onClick={() => { void openWalkthroughWindow("ask-for-access"); }}>Show Me →</button></article>
        <article><h2>Dashboard</h2><p>For the author and managers: approvals waiting, requests pulled from Discord, and what is connected. Approving posts the unlock code back automatically.</p><button className="guide-link" onClick={() => { void openWalkthroughWindow("release-chapter"); }}>Show Me →</button></article>
        {canPerform(role, "manage") && <article className="owner-directions"><h2>For MaggotClaw — One-Time Setup</h2><p>1. Settings → Owner → Project Files → <strong>Import From The Bridge</strong>, then Save. Your computer now talks to Dropbox itself — the bridge no longer needs to run.<br/>2. Projects → your project → View The File List → rate the files → <strong>Publish Reader Links</strong>. This makes the read-only links friends download the book through.<br/>3. Messages → <strong>Copy Messaging Key</strong>. Send that one key privately to each friend — it connects their chat and their book downloads.</p><button className="guide-link" onClick={() => { void openWalkthroughWindow("owner-setup"); }}>Show Me →</button></article>}
        {canPerform(role, "manage") && <article className="owner-directions"><h2>For MaggotClaw — Everyday</h2><p><strong>Release a chapter:</strong> Dashboard → Released Chapters → tick it → Publish. Every reader's app picks it up when it next opens.<br/><strong>Someone asks for access:</strong> the alert appears when the app opens; approve from the dashboard and the unlock code posts back to Discord by itself.<br/><strong>Push your writing:</strong> save it in the book folder on your desktop, then Update From Book Folder; files you drop in 05 Approved Uploads go up with Upload Approved. Revised chapters reach readers automatically — links always serve the newest version.<br/><strong>New app version for everyone:</strong> ask your assistant to build and push the update; friends get it from Check For Updates.</p><button className="guide-link" onClick={() => { void openWalkthroughWindow("release-chapter"); }}>Show Me →</button></article>}
        <article><h2>Settings</h2><p>Updates and the share link, and for the owner: Discord keys and View as — see the whole app the way a Reader or Editor sees it, then click your name to come back.</p><button className="guide-link" onClick={() => { void openWalkthroughWindow("settings-again"); }}>Show Me →</button></article>
        <article><h2>The OK GO Button</h2><p>A small green button that floats over everything and can be dragged anywhere you like. Press it and it counts down three, two, one before "OK GO" goes through to the AI — press again during the countdown to call it off. Nothing is ever approved by accident.</p><button className="guide-link" onClick={() => { void openWalkthroughWindow("okgo-button"); }}>Show Me →</button></article>
        {canPerform(role, "manage") && <article className="owner-directions"><h2>For MaggotClaw — Human Maker</h2><p>Your prose bench. Pick a chapter or paste a passage and press Run The Audit: it scans against your own Human Maker codex — all forty-five tells, your numbering, your fixes — entirely on this computer.<br/>The mechanical tells are caught automatically. The ones no machine can judge (voice, flair, subtext, dialogue friction) are listed underneath to read aloud for.<br/><strong>Copy Audit For The Rewrite</strong> puts the findings, the Ward Directive, and the canon protections on your clipboard — paste that to Claude with the passage and say Ok Go.</p><button className="guide-link" onClick={() => { void openWalkthroughWindow("human-maker-tour"); }}>Show Me →</button></article>}
      </section>
      {"__TAURI_INTERNALS__" in window && <section className="dash-section">
        <h2>Show Me How</h2>
        <p className="board-hint">Each one opens a little window that stays on top and takes you through it a step at a time.</p>
        <div className="guide-list">
          {walkthroughsFor(canPerform(realProfileRole(readerName), "manage")).map((guide) => <button
            key={guide.id}
            className="guide-row"
            onClick={() => { void openWalkthroughWindow(guide.id); }}
          >
            <span><strong>{guide.name}</strong><small>{guide.why}</small></span>
            <span>→</span>
          </button>)}
        </div>
      </section>}
    </main>;
  }

  if (screen === "home") {
    return <main className="app-shell home-shell">
      <button className="who-chip home-corner" onClick={() => setScreen("profile")} title="Your profile">{readerName || "Guest"} · {roleLabel(role)}{unanswered(role, loadAnswers(readerName)).length > 0 && <span className="pending-badge">{unanswered(role, loadAnswers(readerName)).length}</span>}</button>
      <header className="hero"><BannerWithVersion /></header>
      <section className="home-toolbar">
        <button className="pill-button chip" onClick={() => openSettingsFrom("home")}>Settings</button>
        <button className="pill-button chip" onClick={() => setScreen("directions")}>Directions</button>
        <ThemeToggle />
        {/* The switch stays on the real owner's authority, never the borrowed
            one — otherwise looking through a reader's eyes takes away the very
            control needed to stop looking, and only a restart gets you out. */}
        {/* Your name now lives in the corner of every page, like any other
            app, so the toolbar only carries the view-as switch. */}
        {canPerform(realProfileRole(readerName), "manage") && getViewAs() &&
          <label className="pill-button chip viewing-as">Viewing as
              <select value={getViewAs() ?? "administrator"} onChange={(event) => {
                const option = event.target.value as ProjectRole;
                setViewAs(option === "administrator" ? null : option);
                window.location.reload();
              }}>
                <option value="administrator">Myself — Author / Owner</option>
                {(["support", "manager", "editor", "reviewer", "contributor", "reader"] as ProjectRole[])
                  .map((option) => <option key={option} value={option}>{roleLabel(option)}</option>)}
              </select>
            </label>}
                {/* Anywhere you go and do work is a card below, with the other rooms
            of the app. Only small controls belong up here — the ones you press
            and stay where you are.

            Show Me How is gone from the toolbar on purpose: a guide is only
            worth offering when something actually needs doing, and Things To
            Do already puts it in front of you then. A standing button for it
            implies there is always something outstanding. */}
        {/* Readers only read: no OK GO for them (Master-49, 2026-12-06). */}
        {"__TAURI_INTERNALS__" in window && role !== "reader" && canPerform(role, "propose") &&
          <button className="pill-button chip" onClick={() => { void openOkGoWindow(); }}>OK GO Button</button>}
      </section>
      {readerName === "Test Profile" && <div className="test-mode-banner">TEST PROFILE — LOCAL ONLY — NOTHING IS SYNCHRONIZED</div>}
      {setupTasks.length > 0 && <section className={setupTasks.some((t) => t.urgent) ? "todo-strip urgent" : "todo-strip"}>
        <div>
          <strong>{tasksHeadline(setupTasks)}</strong>
          <small>{setupTasks[0].title} — {setupTasks[0].why}</small>
        </div>
        <button className="primary" onClick={() => setScreen("things-to-do")}>Show Me</button>
      </section>}
      {discordWaiting > 0 && canPerform(role, "manage") && <section className="welcome-strip">
        <span className="reader-note"><strong>{discordWaiting} Access Request{discordWaiting === 1 ? " Is" : "s Are"} Waiting On Discord.</strong> <button className="text-button inline" onClick={openDashboard}>Open The Dashboard</button></span>
      </section>}
      {/* "Up to date" is housekeeping, not news — it belongs with
          the files, and it already appears there. Only the case that needs
          doing something about earns a place on the main screen. */}
      {syncMessage.includes("Newer") && <section className="welcome-strip">
        <span className="reader-note">{syncMessage}. <button className="text-button inline" onClick={() => { void openLongRotWorkspace(); }}>Open The Workspace To Update</button></span>
      </section>}
      {/* Projects is the working side of the whole program and gets used more
          than everything below it put together, so it is a bar of its own
          rather than the third card in a grid. */}
      <button className="projects-bar" onClick={openProjects}>
        <img className="mode-icon image-icon" src="/mcg-social-circle.png" alt="MaggotClaw Games" />
        <span><strong>Projects</strong><small>{canPerform(role, "review") ? "Open a project, review its local files, and use the actions allowed for your role." : "Editing the project files needs approval from the owner."}</small></span>
        <span aria-hidden="true">→</span>
      </button>
      <section className="mode-grid">
        <button className="mode-card" onClick={() => setScreen("library")}><img className="mode-icon image-icon" src={activeProject().icon} alt="" /><span><strong>Reader Mode</strong><small>Read or listen, save your place, and record comments.</small></span><span>→</span></button>
        {/* Voice Companion card taken off the menu 2026-10-16 (owner): it lives on as its own program, Mouthpiece. The screens behind it are still in the code, but nothing here opens them. */}
        {/* Rooms of the app, not controls: you go here and work. The order is
            his: reading and talking first, then the owner's daily work, then
            the people and settings behind it, and Tell MaggotClaw last. */}
        {canPerform(role, "manage") && <button className="mode-card owner-mode" onClick={openDashboard}><span className="mode-icon owner-mark" aria-hidden="true" /><span><strong>Dashboard</strong><small>Approvals waiting on you, requests pulled from Discord, and which chapters are released.</small></span>
          {(requests.length + discordWaiting) > 0 ? <span className="pending-badge">{requests.length + discordWaiting}</span> : <span>→</span>}</button>}
        {canPerform(role, "manage") && <button className="mode-card files-mode" onClick={() => openFilesFrom("home")}><span className="mode-icon files-mark" aria-hidden="true" /><span><strong>Downloadable Files</strong><small>Choose who downloads each file, which file readers open for a chapter, and see who changed what.</small></span><span>→</span></button>}
        <button className="mode-card chat-mode" onClick={() => setScreen("chat")}><span className="mode-icon chat-mark" aria-hidden="true" /><span><strong>Messages</strong><small>Rooms and voice calls for readers, editors, and the author.</small></span><span>→</span></button>
        {(canPerform(role, "manage") || (canPerform(role, "upload") && humanMakerAllows(humanMakerNames(), readerName))) &&
          <button className="mode-card maker-mode" onClick={() => setScreen("human-maker")}><span className="mode-icon maker-mark" aria-hidden="true" /><span><strong>Human Maker</strong><small>Audit a chapter against your own codex, then send the findings straight to Claude for the rewrite.</small></span><span>→</span></button>}
        {canPerform(role, "manage") && <button className="mode-card ai-mode" onClick={() => setScreen("claude-access")}><span className="mode-icon ai-mark" aria-hidden="true" /><span><strong>AI Settings</strong><small>How every assistant should talk to you, what each is allowed to do, and what Claude has done.</small></span>
          {claudeLog.some((r) => r.state === "waiting") ? <span className="pending-badge">{claudeLog.filter((r) => r.state === "waiting").length}</span> : <span>→</span>}</button>}
        {canPerform(role, "manage") && <button className="mode-card people-mode" onClick={() => setScreen("people")}><span className="mode-icon people-mark" aria-hidden="true" /><span><strong>People</strong><small>Everyone who reads or works on the book, and what each of them is allowed to do.</small></span><span>→</span></button>}
        {/* Suggestions used to be its own toolbar button and its own screen,
            which was the same job twice — this is where both live now. */}
        <button className="mode-card tell-mode" onClick={() => setScreen("feedback")}><span className="mode-icon tell-mark" aria-hidden="true" /><span><strong>Tell MaggotClaw</strong><small>Have a suggestion, having a problem with the app, or just want to tell MaggotClaw something? Do it right here.</small></span><span>→</span></button>
      </section>
    </main>;
  }

  if (screen === "projects") {
    return <main className="app-shell projects-list-shell">
      <header className="topbar"><button className="text-button" onClick={() => setScreen("home")}>← Back</button><span className="eyebrow">Projects</span><button className="who-chip" onClick={() => setScreen("profile")} title="Your profile">{readerName} · {roleLabel(role)}</button></header>
      <section className="project-tiles">
        {projectList.map((project) => {
          const isActive = project.id === activeProject().id;
          return <button key={project.id} className={project.id === "project-zero" ? "project-tile project-zero-tile" : "project-tile"} onClick={() => {
            if (project.id === "project-zero") { setActiveProjectId(project.id); void applyActiveProject(); setScreen("project-zero"); return; }
            setActiveProjectId(project.id);
            void applyActiveProject().then(() => openLongRotWorkspace());
          }}>
            <img className="project-placeholder project-icon-image" src={project.icon} alt="" />
            <span><strong>{project.name}</strong><small>{project.id === "project-zero"
              ? "Project added · Folder ready, nothing in it yet"
              : isActive && workspace?.initialized
                ? `${workspace.downloadedFiles} Files On This Computer${syncMessage ? ` · ${syncMessage}` : ""}`
                : "Open To Set Up"}</small></span>
            <span>Open →</span>
          </button>;
        })}
      </section>
      {canPerform(role, "manage") && <section className="dash-section stands-apart">
        <h2>Add A Project</h2>
        <p className="board-hint">A project is anything you are working on. Name it, and it gets its own folder in your storage alongside the others.</p>
        <div className="pronun-row">
          {/* One field. Every project sits beside the others and its folder is
              simply its name, so asking for the path was asking the author to
              type back something the app already knew. */}
          <input value={newProjectName} placeholder="Project name" onChange={(event) => setNewProjectName(event.target.value)} />
          <button className="primary tiny" disabled={!isSafeProjectName(newProjectName) || !isSafeDropboxRoot(projectFolderFor(newProjectName))} onClick={() => {
            addProject(newProjectName, projectFolderFor(newProjectName));
            setProjectList(allProjects());
            setNewProjectName("");
            setStatus("Project added. Open it to set up its local workspace.");
          }}>Add</button>
        </div>
        {newProjectName.trim() && <p className="board-hint">Its files will live in <strong>{projectFolderFor(newProjectName)}</strong>.</p>}
        {projectList.filter((p) => !p.builtIn).map((p) => <div key={p.id} className="pronun-row">
          <input value={p.name} readOnly />
          <button className="text-button" onClick={() => { removeProject(p.id); setProjectList(allProjects()); }}>✕</button>
        </div>)}
      </section>}
    </main>;
  }

  if (screen === "project-zero") {
    return <main className="app-shell project-shell">
      <header className="topbar"><button className="text-button" onClick={() => setScreen("projects")}>← Back</button><span className="eyebrow">Project Zero Author</span><button className="who-chip" onClick={() => setScreen("profile")} title="Your profile">{readerName} · {roleLabel(role)}</button></header>
      <section className="project-heading"><div><p className="eyebrow">Project Added</p><h1>Project Zero Author</h1><p>This project is selectable. Its local filing structure and remote source still need to be configured.</p></div></section>
      <section className="workspace-card"><div><span>Local workspace</span><strong>Not prepared</strong><small>No Project Zero Author files have been created or changed.</small></div><div><span>Remote files</span><strong>Not connected</strong><small>No storage location has been assigned yet.</small></div><div><span>Project actions</span><strong>Safely locked</strong><small>Download and upload stay unavailable until the project source is explicitly configured.</small></div></section>
      <section className="workspace-actions"><button disabled>Prepare Workspace</button><button disabled>Download or Update</button>{canPerform(role, "review") && <button disabled>Review Changes</button>}{canPerform(role, "upload") && <button disabled>Upload Approved</button>}</section>
      <footer className="safe-status">Project Zero Author has been added to the app. Nothing was synchronized.</footer>
    </main>;
  }

  if (screen === "project-review") {
    return <main className="app-shell project-shell">
      <header className="topbar"><button className="text-button" onClick={() => setScreen("project-workspace")}>← Back</button><span className="eyebrow">Review Queue</span><button className="who-chip" onClick={() => setScreen("profile")} title="Your profile">{readerName} · {roleLabel(role)}</button></header>
      <section className="projects-heading"><h1>Proposed Changes</h1><p>Nothing is waiting for review yet. Future AI and human drafts will appear here before anything can be approved for upload.</p></section>
      <section className="empty-state"><strong>No proposed changes</strong><p>Nothing stored was changed.</p></section>
    </main>;
  }

  if (screen === "project-explorer") {
    return <ProjectExplorer onBack={() => setScreen("project-workspace")} />;
  }

  if (screen === "things-to-do") {
    return <main className="app-shell project-shell">
      <header className="topbar"><button className="text-button" onClick={() => setScreen("home")}>← Back</button><span className="eyebrow">Things To Do</span><button className="who-chip" onClick={() => setScreen("profile")} title="Your profile">{readerName} · {roleLabel(role)}</button></header>
      <section className="projects-heading"><h1>{setupTasks.length ? tasksHeadline(setupTasks) : "Nothing Left To Do"}</h1><p>{setupTasks.length ? "Each one opens the guide that walks you through it." : "Everything is set up. This page will tell you if that ever changes."}</p></section>
      <section className="comments-list">
        {setupTasks.map((task) => <article key={task.id} className={task.urgent ? "tell-card high" : "tell-card low"}>
          <div className="comment-meta"><span>{task.urgent ? "Needed now" : "When you get a moment"}</span></div>
          <h2 style={{ margin: "4px 0" }}>{task.title}</h2>
          <p>{task.why}</p>
          <div className="request-actions">
            <button className="primary" onClick={() => {
              if (task.guide && "__TAURI_INTERNALS__" in window) { void openWalkthroughWindow(task.guide); return; }
              if (task.screen) { if (task.screen === "settings") settingsReturn.current = "things-to-do"; setScreen(task.screen as Screen); }
            }}>{task.guide ? "Show Me How" : "Take Me There"}</button>
          </div>
        </article>)}
        {setupTasks.length === 0 && <div className="empty-state"><strong>All set</strong><p>Nothing is waiting.</p></div>}
      </section>
    </main>;
  }

  if (screen === "people") {
    return <main className="app-shell project-shell">
      <header className="topbar"><button className="text-button" onClick={() => setScreen("home")}>← Back</button><span className="eyebrow">People</span><button className="who-chip" onClick={() => setScreen("profile")} title="Your profile">{readerName} · {roleLabel(role)}</button></header>

      <section className="form-actions">
        <button className="primary" disabled={peopleBusy} onClick={() => {
          setPeopleBusy(true);
          void fetchDiscordRequests().then(() => undefined).catch(() => undefined);
          // Pull the onboarding summaries people's apps posted.
          void (async () => {
            try {
              const { invoke } = await import("@tauri-apps/api/core");
              const messages = await invoke<Array<{ content?: string }>>("fetch_discord_messages", {
                botToken: getBotToken(), channelId: getRequestsChannelId(), limit: 100, after: null
              });
              let roster = loadPeople();
              let found = 0;
              for (const message of Array.isArray(messages) ? messages : []) {
                const parsed = parseProfileMessage(message.content ?? "");
                if (parsed) { roster = upsertPerson(roster, parsed); found += 1; }
              }
              savePeople(roster);
              setPeople(sortedPeople(roster));
              setStatus(found ? `Found ${found} joining message${found === 1 ? "" : "s"}.` : "No new joining messages on Discord.");
            } catch (error) {
              setStatus(message(error));
            } finally {
              setPeopleBusy(false);
            }
          })();
        }}>{peopleBusy ? "Checking…" : "Check Discord For New People"}</button>
        <button disabled={peopleBusy || !people.length} onClick={() => {
          setPeopleBusy(true);
          void publishPeople(client, people)
            .then((written) => setStatus(`${written} people files written to the project's People folder on Dropbox.`))
            .catch(() => setStatus("The people files could not be written. Nothing was changed."))
            .finally(() => setPeopleBusy(false));
        }}>Save People Files</button>
      </section>

      <section className="comments-list">
        {people.length === 0 && <div className="empty-state"><strong>Nobody yet</strong><p>When someone finishes onboarding, their answers arrive in Discord — press Check Discord For New People and they land here.</p></div>}
        {people.map((person) => <article key={person.name} className="saved-comment">
          <div className="comment-meta"><span>{roleLabel(person.role)}</span><time>{person.joinedAt ? new Date(person.joinedAt).toLocaleDateString() : ""}</time></div>
          <h2>{person.name}{person.nickname ? ` — “${person.nickname}”` : ""}</h2>
          <div className="person-rows">
            {person.email && <span>✉ <a href={`mailto:${person.email}`} onClick={(e) => { e.preventDefault(); void import("@tauri-apps/api/core").then(({ invoke }) => invoke("open_url", { url: `mailto:${person.email}` })); }}>{person.email}</a></span>}
            {person.phone && <span>☎ {person.phone}</span>}
            {person.where && <span>📍 {person.where}</span>}
            {person.discord && <span>💬 {person.discord}</span>}
            {person.furthest && <span>📖 {person.furthest}</span>}
          </div>
          {person.reads && <p><strong>Reads:</strong> {person.reads}</p>}
          {person.authors && <p><strong>Favourites:</strong> {person.authors}</p>}
          {person.avoid && <p><strong>Rather not read:</strong> {person.avoid}</p>}
          {person.notes && <p><strong>Notes:</strong> {person.notes}</p>}
          <div className="request-actions">
            <label>Role<select value={person.role} onChange={(event) => {
              const next = upsertPerson(people, { name: person.name, role: event.target.value as ProjectRole });
              savePeople(next); setPeople(sortedPeople(next));
            }}>{ROLE_ORDER.map((r) => <option key={r} value={r}>{roleLabel(r)}</option>)}</select></label>
            <button onClick={() => { setScreen("chat"); }}>Message</button>
            <button onClick={() => { if (window.confirm(`Remove ${person.name} from your people list? Their files on Dropbox stay where they are.`)) { const next = removePerson(people, person.name); savePeople(next); setPeople(sortedPeople(next)); } }}>Remove</button>
          </div>
        </article>)}
      </section>
      <footer className="safe-status">{status}</footer>
    </main>;
  }

  if (screen === "feedback") {
    const mine = loadFeedback();
    return <main className="app-shell project-shell">
      <header className="topbar"><button className="text-button" onClick={() => setScreen("home")}>← Back</button><span className="eyebrow">Tell MaggotClaw</span><button className="who-chip" onClick={() => setScreen("profile")} title="Your profile">{readerName} · {roleLabel(role)}</button></header>

      {/* What everyone else has said. It was arriving in Discord all along,
          mixed in with request codes, so this page only ever showed the
          owner his own notes. */}
      {canPerform(role, "manage") && <section className="dash-section">
        <h2>What People Have Told You{arrived.length > 0 && <span className="pending-badge">{arrived.length}</span>}</h2>
        <div className="form-actions">
          <button className="primary" disabled={arrivedBusy} onClick={() => {
            if (!discordReadingConfigured()) { setArrivedNote("Add the bot key and channel in Settings → Owner to read what people have sent."); return; }
            setArrivedBusy(true);
            void fetchArrivedFeedback(getBotToken(), getRequestsChannelId())
              .then((list) => { setArrived(list); setArrivedNote(list.length ? "" : "Nothing has come in yet."); })
              .catch(() => setArrivedNote("Could not reach Discord just now."))
              .finally(() => setArrivedBusy(false));
          }}>{arrivedBusy ? "Checking…" : "Check For Feedback"}</button>
        </div>
        {arrivedNote && <p className="board-hint">{arrivedNote}</p>}
        {arrived.map((item, index) => <article key={`${item.from}-${item.at}-${index}`} className="tell-card low">
          <div className="comment-meta">
            <span>{item.kind === "problem" ? "Problem" : item.kind === "idea" ? "Idea" : `Rating ${"★".repeat(item.rating ?? 0)}${"☆".repeat(5 - (item.rating ?? 0))}`}</span>
            <span>{item.area}</span>
          </div>
          <p>{item.text}</p>
          <small>{item.from}{item.at ? ` · ${new Date(item.at).toLocaleString()}` : ""}</small>
        </article>)}
      </section>}

      <section className="dash-section">
        <label>What is this about?<select value={feedbackArea} onChange={(event) => setFeedbackArea(event.target.value)}>
          {FEEDBACK_AREAS.map((area) => <option key={area}>{area}</option>)}
        </select></label>
        <label>Is this a rating, an idea, or a problem?<select value={feedbackKind} onChange={(event) => setFeedbackKind(event.target.value as typeof feedbackKind)}>
          <option value="rating">A rating</option><option value="idea">An idea</option><option value="problem">A problem</option>
        </select></label>
        {feedbackKind === "rating" && <div className="star-row">
          {[1, 2, 3, 4, 5].map((n) => <button key={n} className={n <= feedbackRating ? "star on" : "star"} onClick={() => setFeedbackRating(n)}>★</button>)}
        </div>}
        <label>Tell MaggotClaw in your own words<textarea rows={5} value={feedbackText} placeholder={feedbackKind === "problem" ? "What happened, and what were you doing?" : feedbackKind === "idea" ? "What would make this better?" : "What did you like or dislike?"} onChange={(event) => setFeedbackText(event.target.value)} /></label>
        <label className="check-setting"><input type="checkbox" checked={shareDiag} onChange={(event) => { setShareDiag(event.target.checked); setShareDiagnostics(event.target.checked); }} /> Include what went wrong technically (helps fix it — never includes your reading or writing)</label>
        <div className="form-actions">
          <button className="primary" disabled={!feedbackText.trim() || feedbackBusy} onClick={() => {
            setFeedbackBusy(true);
            const list = addFeedback({ kind: feedbackKind, area: feedbackArea, rating: feedbackKind === "rating" ? feedbackRating : undefined, text: feedbackText.trim(), from: readerName });
            const item = list[list.length - 1];
            const body = shareDiag && feedbackKind === "problem"
              ? `${feedbackMessage(item)}\n\n---\n${diagnosticsReport(appVersion, loadUsage(), loadErrors())}`
              : feedbackMessage(item);
            void sendRequestToDiscord(body).then((sent) => {
              if (sent) markFeedbackSent(item.id);
              setStatus(sent ? "Sent to MaggotClaw. Thank you." : requestWebhookConfigured() ? "Saved here — it will go when the connection is back." : `${NO_WEBHOOK_MESSAGE} It is saved here.`);
              setFeedbackText("");
            }).finally(() => setFeedbackBusy(false));
          }}>{feedbackBusy ? "Sending…" : "Send To MaggotClaw"}</button>
        </div>
      </section>

      {mine.length > 0 && <section className="dash-section">
        <h2>What You Have Sent</h2>
        <ul className="request-list">{[...mine].reverse().slice(0, 20).map((item) => <li key={item.id} className="request-card">
          <div className="request-who"><strong>{item.kind === "rating" ? `${"★".repeat(item.rating ?? 0)} ${item.area}` : `${item.kind === "idea" ? "Idea" : "Problem"} — ${item.area}`}</strong><span className={item.sent ? "update-status ok" : "update-status warn"}>{item.sent ? "sent" : "waiting"}</span></div>
          <p className="request-reason">{item.text}</p>
        </li>)}</ul>
      </section>}
      <footer className="safe-status">{status}</footer>
    </main>;
  }

  if (screen === "claude-access") {
    const waiting = claudeLog.filter((r) => r.state === "waiting");
    return <main className="app-shell project-shell">
      <header className="topbar"><button className="text-button" onClick={() => setScreen("home")}>← Back</button><span className="eyebrow">AI Settings</span><button className="who-chip" onClick={() => setScreen("profile")} title="Your profile">{readerName} · {roleLabel(role)}</button></header>

      <section className="dash-section">
        <h2>How It Should Act</h2>
        <p className="board-hint">Press what you want. Each button adds one plain rule — not a mood, because "be clear" changes nothing and "say what was not changed" changes everything. Edit the words afterwards; your version is what gets saved.</p>
        {(["Length", "Care", "Working"] as const).map((group) => <div key={group} className="behaviour-group">
          <span className="eyebrow">{group}</span>
          <div className="behaviour-buttons">
            {BEHAVIOUR_CHOICES.filter((choice) => choice.group === group).map((choice) => <button
              key={choice.id}
              className={behaviour.picked.includes(choice.id) ? "behaviour-chip on" : "behaviour-chip"}
              title={choice.line}
              onClick={() => {
                const picked = behaviour.picked.includes(choice.id)
                  ? behaviour.picked.filter((id) => id !== choice.id)
                  : [...behaviour.picked, choice.id];
                // Re-composing replaces hand edits, so only do it while the box
                // still holds exactly what the buttons last produced.
                const untouched = behaviour.text.trim() === composeBehaviour(behaviour.picked).trim();
                const next = { picked, text: untouched ? composeBehaviour(picked) : behaviour.text };
                setBehaviour(next); saveBehaviour(next); setBehaviourNote("");
              }}
            >{choice.label}</button>)}
          </div>
        </div>)}

        {conflicts(behaviour.picked).map(([a, b]) => <p key={`${a}-${b}`} className="update-status warn">
          <strong>{labelOf(a)}</strong> and <strong>{labelOf(b)}</strong> pull against each other. Two rules that contradict do not meet in the middle — you get neither. Pick one.
        </p>)}
        {behaviour.picked.length > TOO_MANY && <p className="update-status warn">
          That is {behaviour.picked.length} rules. The more you give an assistant, the less each one counts. The strongest three or four beat all twelve.
        </p>}

        <label>What gets saved
          <textarea rows={9} value={behaviour.text} placeholder="Press some buttons above, or write it yourself." onChange={(event) => {
            const next = { ...behaviour, text: event.target.value };
            setBehaviour(next); saveBehaviour(next); setBehaviourNote("");
          }} />
        </label>
        <div className="form-actions">
          <button className="primary" disabled={!behaviour.text.trim() || behaviourBusy} onClick={() => {
            setBehaviourBusy(true);
            const body = behaviourFile(behaviour.text, new Date().toLocaleDateString());
            void client.writeText(behaviourPath(), body)
              .then(() => setBehaviourNote("Saved. Every assistant reading your instruction files follows it from now on."))
              .catch(() => setBehaviourNote("Saved on this computer, but your storage could not be reached. Try again and it will go up."))
              .finally(() => setBehaviourBusy(false));
          }}>{behaviourBusy ? "Saving…" : "Save For Every Assistant"}</button>
          <button disabled={!behaviour.text.trim()} onClick={() => { void navigator.clipboard?.writeText(behaviour.text).then(() => setBehaviourNote("Copied. Paste it into the assistant's own settings.")).catch(() => undefined); }}>Copy It Instead</button>
          <button disabled={behaviourBusy} onClick={() => {
            setBehaviourBusy(true);
            // Show what is really in force, including anything edited by hand
            // on Dropbox — otherwise the app and the file drift apart.
            void client.readText(behaviourPath())
              .then((text) => {
                const next = { picked: behaviour.picked, text: parseBehaviourFile(text) };
                setBehaviour(next); saveBehaviour(next);
                setBehaviourNote("Loaded what is saved right now.");
              })
              .catch(() => setBehaviourNote("Nothing saved yet."))
              .finally(() => setBehaviourBusy(false));
          }}>Load What Is Saved</button>
        </div>
        {behaviourNote && <p className="board-hint">{behaviourNote}</p>}
      </section>

      <section className="dash-section">
        <h2>Reading Out Loud</h2>
        <p className="board-hint">The companion waits for a reply to finish before it starts reading. To read while the words are still arriving it has to take them from the window directly, and whether that is possible depends on how the window is built. This looks and reports back. It presses nothing.</p>
        <p className="board-hint">Ask the assistant something long. Press First Look a second or two in, then Second Look before it finishes — both while the words are still moving. Then press Send To Claude.</p>
        <div className="form-actions">
          <button disabled={!!inspectBusy} onClick={() => {
            setInspectBusy("first"); setInspectFirst(""); setInspectSent("");
            void import("@tauri-apps/api/core")
              .then(({ invoke }) => invoke<string>("inspect_conversation_text", { target: aiTarget === "grok" ? "focused" : aiTarget }))
              .then(setInspectFirst)
              .catch((error) => setInspectFirst(message(error)))
              .finally(() => setInspectBusy(""));
          }}>{inspectBusy === "first" ? "Looking…" : "First Look"}</button>
        </div>
        {inspectFirst && <pre className="file-text">{inspectFirst}</pre>}
        <div className="form-actions">
          <button disabled={!!inspectBusy} onClick={() => {
            setInspectBusy("second"); setInspectSecond(""); setInspectSent("");
            void import("@tauri-apps/api/core")
              .then(({ invoke }) => invoke<string>("inspect_conversation_text", { target: aiTarget === "grok" ? "focused" : aiTarget }))
              .then(setInspectSecond)
              .catch((error) => setInspectSecond(message(error)))
              .finally(() => setInspectBusy(""));
          }}>{inspectBusy === "second" ? "Looking…" : "Second Look"}</button>
        </div>
        {inspectSecond && <pre className="file-text">{inspectSecond}</pre>}
        <div className="form-actions">
          <button disabled={!!inspectBusy || (!inspectFirst && !inspectSecond)} onClick={() => {
            setInspectSent("");
            void import("@tauri-apps/api/core")
              .then(({ invoke }) => invoke<string>("save_reading_check", { first: inspectFirst, second: inspectSecond }))
              .then((path) => setInspectSent(`Sent. Tell Claude it is ready — it is saved at ${path}`))
              .catch((error) => setInspectSent(message(error)));
          }}>Send To Claude</button>
          <button className="ghost" disabled={!!inspectBusy || (!inspectFirst && !inspectSecond)} onClick={() => {
            setInspectFirst(""); setInspectSecond(""); setInspectSent("");
          }}>Clear Both</button>
        </div>
        {inspectSent && <p className="board-hint">{inspectSent}</p>}
      </section>

      <section className="dash-section">
        <h2>Which Assistant</h2>
        <label>Settings for<select value={aiTarget} onChange={(event) => setAiTarget(event.target.value as typeof aiTarget)}>
          <option value="claude">Claude</option>
          <option value="codex">Codex</option>
          <option value="antigravity">Antigravity IDE</option>
          <option value="current">Current Window</option>
          <option value="chatgpt">ChatGPT</option>
          <option value="grok">Grok</option>
        </select></label>
        <p className="board-hint">{aiTarget === "claude"
          ? "Claude can act inside the app — see Claude's Hands below. It reads your rules from your storage through the project connection."
          : aiTarget === "codex"
          ? "Codex can be talked to through the Voice Companion and can be sent Human Maker audits. It cannot act inside the app."
          : aiTarget === "antigravity"
          ? "Antigravity IDE can be talked to through the Voice Companion. It cannot act inside the app."
          : aiTarget === "current"
          ? "The companion follows whichever program is in focus right now: Claude, ChatGPT, Codex, or Antigravity IDE."
          : "The rules above are saved where this assistant can read them if it has the project connected. Otherwise use Copy It Instead and paste them into its own settings. It cannot act inside the app."}</p>
      </section>

      <section className="dash-section">
        <h2>Companion Debug Tools</h2>
        <p className="board-hint">Use these to see exactly what the voice companion sees when it looks at an AI program. They do not click anything.</p>
        <div className="form-actions">
          <button disabled={!!debugBusy} onClick={async () => {
            setDebugBusy(true); setDebugOutput([]);
            try {
              const { invoke } = await import("@tauri-apps/api/core");
              const list: string[] = await invoke("debug_list_windows");
              setDebugOutput(list);
            } catch (error) { setDebugOutput([message(error)]); }
            setDebugBusy(false);
          }}>{debugBusy ? "Looking…" : "List All Windows"}</button>
        </div>
        <div className="form-actions">
          <button disabled={!!debugBusy} onClick={async () => {
            const title = prompt("Window title to inspect (partial match):");
            if (!title) return;
            setDebugBusy(true); setDebugOutput([]);
            try {
              const { invoke } = await import("@tauri-apps/api/core");
              const tree: string[] = await invoke("debug_window_tree", { partialTitle: title });
              setDebugOutput(tree);
            } catch (error) { setDebugOutput([message(error)]); }
            setDebugBusy(false);
          }}>{debugBusy ? "Looking…" : "Show Window Tree"}</button>
          <button disabled={!!debugBusy} onClick={async () => {
            const title = prompt("Window title to search (partial match):");
            if (!title) return;
            setDebugBusy(true); setDebugOutput([]);
            try {
              const { invoke } = await import("@tauri-apps/api/core");
              const hits: string[] = await invoke("debug_find_input", { partialTitle: title });
              setDebugOutput(hits);
            } catch (error) { setDebugOutput([message(error)]); }
            setDebugBusy(false);
          }}>{debugBusy ? "Looking…" : "Find Input Box"}</button>
          <button disabled={!!debugBusy} onClick={async () => {
            const title = prompt("Window title (partial match):");
            if (!title) return;
            const name = prompt("Button name contains:");
            if (!name) return;
            setDebugBusy(true); setDebugOutput([]);
            try {
              const { invoke } = await import("@tauri-apps/api/core");
              const hits: string[] = await invoke("debug_find_buttons", { partialTitle: title, nameContains: name });
              setDebugOutput(hits);
            } catch (error) { setDebugOutput([message(error)]); }
            setDebugBusy(false);
          }}>{debugBusy ? "Looking…" : "Find Buttons"}</button>
        </div>
        {debugOutput.length > 0 && <pre className="file-text">{debugOutput.join("\n")}</pre>}
      </section>

      <section className="dash-section"><h2>Claude's Hands</h2><p>What Claude is allowed to do inside the app, everything it has done, and anything waiting on your OK GO.</p></section>

      <section className="dash-section">
        <label className="check-setting"><input type="checkbox" checked={claudeOn} onChange={(event) => { setClaudeOn(event.target.checked); setClaudeAccess(event.target.checked); }} /> Let Claude act inside this app</label>
        <p className="board-hint">When this is on, the app checks your storage every few seconds for Claude's requests. Opening screens, changing settings, teaching the narrator, saving notes and new files happen straight away. Rewrites, file moves, and chapter releases wait for your OK GO below.</p>
        {/* The manual itself lives on Dropbox now. Handing over one line that
            points at it means Claude reads the current version rather than
            whatever was pasted into some conversation months ago. */}
        <p className="board-hint">The full instructions are kept with your project files, at <strong>Operations → 02 AI Behavior Profile Specification → Claude App Actions</strong>. Claude reads them from there, so they are never out of date.</p>
        <div className="form-actions">
          <button className="primary" onClick={() => { void navigator.clipboard?.writeText(claudePointer()).then(() => setStatus("Copied. Paste it into Claude's Project instructions once — every conversation in that project will have it from then on.")).catch(() => undefined); }}>Copy The One Line For Claude</button>
          <button onClick={() => { void navigator.clipboard?.writeText(claudeInstructions()).then(() => setStatus("Full instructions copied. Only needed if Claude cannot reach your project files.")).catch(() => undefined); }}>Copy The Whole Manual Instead</button>
        </div>
      </section>

      <section className="dash-section">
        <h2>Waiting For Your OK GO <span className="pending-badge">{waiting.length}</span></h2>
        {waiting.length === 0
          ? <div className="empty-state"><strong>Nothing waiting</strong><p>Anything Claude asks that would change the book itself appears here first.</p></div>
          : waiting.map((record) => <article key={record.action.id} className="request-card">
              <div className="request-who"><strong>{describeAction(record.action)}</strong><span>{new Date(record.at).toLocaleString()}</span></div>
              {record.action.why && <p className="request-reason">"{record.action.why}"</p>}
              {record.action.kind === "propose_edit" && <div className="diff-box">
                <div className="diff-side was"><span>Was</span><p>{record.action.find}</p></div>
                <div className="diff-side becomes"><span>Becomes</span><p>{record.action.replace}</p></div>
              </div>}
              <div className="request-actions">
                <button onClick={() => { setClaudeLog(updateLogState(record.action.id, "declined", "You declined it. Nothing was changed.")); }}>Decline</button>
                <button className="primary" onClick={() => {
                  void runClaudeAction(record.action)
                    .then((note) => setClaudeLog(updateLogState(record.action.id, "approved", note)))
                    .catch((error) => setClaudeLog(updateLogState(record.action.id, "failed", message(error))));
                }}>OK GO</button>
              </div>
            </article>)}
      </section>

      <section className="dash-section">
        <h2>Everything Claude Has Done</h2>
        {claudeLog.length === 0
          ? <div className="empty-state"><strong>Nothing yet</strong><p>Turn the switch on, hand Claude the instructions, and its work shows up here.</p></div>
          : <ul className="request-list">{claudeLog.slice(0, 60).map((record) => <li key={record.action.id + record.at} className="request-card">
              <div className="request-who"><strong>{describeAction(record.action)}</strong><span className={record.state === "failed" ? "update-status warn" : "update-status ok"}>{record.state}</span></div>
              <p className="request-reason">{record.note}</p>
              <time>{new Date(record.at).toLocaleString()}</time>
            </li>)}</ul>}
      </section>
      <footer className="safe-status">{status}</footer>
    </main>;
  }

  if (screen === "human-maker") {
    return <HumanMakerScreen readerName={readerName} role={role} onBack={() => setScreen("home")} onProfile={() => setScreen("profile")} />;
  }

  if (screen === "workspace-files") {
    return <WorkspaceFilesScreen role={role} readerName={readerName} client={client} onBack={() => setScreen(filesReturn.current)} onProfile={() => setScreen("profile")} />;
  }

  if (screen === "project-workspace") {
    return <main className="app-shell project-shell">
      <header className="topbar"><button className="text-button" onClick={() => setScreen("projects")}>← Back</button><span className="eyebrow">{activeProject().name}</span><button className="who-chip" onClick={() => setScreen("profile")} title="Your profile">{readerName} · {roleLabel(role)}</button></header>
      <section className="project-heading"><div><p className="eyebrow">The Long Rot</p><h1>Project Workspace</h1>{activeProject().localFolder ? <p>Your book folder on the desktop is the source. The program and the AI work from safe copies on this computer.</p> : <p>The shared copy stays the source. The AI works from safe copies on this computer.</p>}</div></section>
      <section className="workspace-card">
        <div><span>Local workspace</span><strong>{workspace?.initialized ? "Ready" : "Not prepared yet"}</strong><small>{workspace?.workspacePath || "The standard project folder will be used."}</small></div>
        <div><span>Files downloaded</span><strong>{workspace?.downloadedFiles || 0}</strong><small>{activeProject().localFolder ? "Copied in from your book folder; the character pictures are kept beside them." : `${workspace?.pendingBinaryFiles || 0} Word, PDF, image, or other binary files left on Dropbox: pictures and other kinds the app cannot open.`}<br/>Last completed file save: {formatWorkspaceTime(workspace?.lastDownloadAt || null)}{syncMessage ? <><br/>{syncMessage}</> : null}<br/><button className="text-button inline" onClick={() => openFilesFrom("project-workspace")} disabled={!workspace?.downloadedFiles}>View The File List →</button></small></div>
        {activeProject().localFolder && canPerform(role, "manage") && <div><span>Last backup</span><strong>{vaultBackup ? vaultBackup.lastBackupLocal : "Never"}</strong><small>{vaultBackup ? `${vaultBackup.files} files on the VaultMag drive (D:\\Instar Backup)${vaultBackup.snapshot ? ` · snapshot ${vaultBackup.snapshot}` : ""}${vaultBackup.totalWords !== undefined ? ` · ${vaultBackup.totalWords.toLocaleString()} words` : ""}.` :"Press Backup to copy the book folder and settings to the VaultMag drive (D:\\Instar Backup)."}</small></div>}
        <div><span>Uploads</span><strong>{canPerform(role, "manage") ? "Owner Only" : "Locked"}</strong><small>{activeProject().localFolder ? "Nothing is uploaded: you write in the book folder on your desktop, then press Update From Book Folder." : canPerform(role, "manage") ? "Upload Approved sends everything in 05 Approved Uploads to the shared copy." : "Uploads run from the owner\u2019s account."}</small></div>
      </section>
      {activeProject().localFolder && canPerform(role, "manage") && vaultBackup?.chapters?.length ? <section className="word-meters" aria-label="Words per chapter at the last backup">
        <h2>Words per chapter <small>{(vaultBackup.totalWords ?? 0).toLocaleString()} in the book · target {CHAPTER_WORD_TARGET.toLocaleString()} a chapter · counted at the last backup</small></h2>
        <ul>{vaultBackup.chapters.map((item) => <li key={item.chapter} title={item.file ?? "No Reader Copy yet"}>
          <span>{item.chapter.replace("Chapter ", "Ch ")}</span>
          <span className={`word-meter ${wordMeterLevel(item.words)}`}><span style={{ width: `${Math.min(100, item.words / CHAPTER_WORD_TARGET * 100)}%` }} /></span>
          <small>{item.words.toLocaleString()}</small>
        </li>)}</ul>
      </section> : null}
      {workspaceProgress && <section className="download-progress"><strong>{workspaceProgress.stage}</strong><p>{workspaceProgress.completed} of {workspaceProgress.total || "?"} text files saved · {workspaceProgress.skipped} other files recorded</p></section>}
      {/* One shape for all of them. Three had the green treatment and three
          did not, which read as three being more important rather than as an
          accident. A mark beside each says what it does at a glance. */}
      <section className="workspace-actions">
        <button onClick={() => setScreen("project-explorer")} disabled={!workspace?.downloadedFiles}><span className="act-mark files" aria-hidden="true" />Explore Files</button>
        {!workspace?.initialized && <button onClick={prepareWorkspace} disabled={workspaceBusy}><span className="act-mark prepare" aria-hidden="true" />Prepare Local Folders</button>}
        {canPerform(role, "download") && <button onClick={downloadWorkspace} disabled={workspaceBusy}><span className="act-mark down" aria-hidden="true" />{workspaceBusy ? "Working…" : activeProject().localFolder ? "Update From Book Folder" : "Download Or Update"}</button>}
        {canPerform(role, "review") && <button onClick={() => setScreen("project-review")} disabled={workspaceBusy}><span className="act-mark review" aria-hidden="true" />Review Changes</button>}
        {activeProject().localFolder ? null : canPerform(role, "manage")
          ? <button onClick={() => { if (window.confirm("Upload everything in 05 Approved Uploads? This changes the real project files everyone sees.")) void uploadApproved(); }} disabled={workspaceBusy}><span className="act-mark up" aria-hidden="true" />Upload Approved</button>
          : canPerform(role, "upload") && <button title="Uploads run from the owner's account for now." disabled><span className="act-mark up" aria-hidden="true" />Upload Approved</button>}
        {activeProject().localFolder && canPerform(role, "manage") && <button onClick={() => void backUpToVault()} disabled={workspaceBusy}><span className="act-mark folder" aria-hidden="true" />Backup</button>}
        <button onClick={() => void openWorkspace()} disabled={!workspace?.initialized || workspaceBusy}><span className="act-mark folder" aria-hidden="true" />Open Local Folder</button>
      </section>
      <footer className="safe-status">{status}</footer>
    </main>;
  }

  if (screen === "voice-targets") {
    return <main className="app-shell target-screen"><header className="topbar"><button className="text-button" onClick={() => setScreen("home")}>← Back</button><span className="eyebrow">Voice Companion</span><button className="who-chip" onClick={() => setScreen("profile")} title="Your profile">{readerName} · {roleLabel(role)}</button></header><section className="library-heading"><div><h2>Choose the program</h2><p>The companion controls the normal Windows program you already use.</p></div></section><section className="home-toolbar page"><button className="pill-button chip" onClick={() => openSettingsFrom("voice-targets")}>Voice Settings</button></section>      <section className="target-grid"><button className="target-card available" onClick={() => openVoiceTarget("claude")}><strong>Claude</strong><small>Available now</small></button><button className="target-card available" onClick={() => openVoiceTarget("chatgpt")}><strong>ChatGPT</strong><small>Available now</small></button><button className="target-card available" onClick={() => openVoiceTarget("codex")}><strong>Codex</strong><small>Available now</small></button><button className="target-card available" onClick={() => openVoiceTarget("antigravity")}><strong>Antigravity IDE</strong><small>Available now</small></button></section></main>;
  }

  if (screen === "comments") {
    const unsent = savedComments.filter((item) => !item.submittedAt);
    return <main className="app-shell comments-shell">
      <header className="topbar"><button className="text-button" onClick={() => setScreen("library")}>← Back</button><span className="eyebrow">My Comments</span><button className="who-chip" onClick={() => setScreen("profile")} title="Your profile">{readerName} · {roleLabel(role)}</button></header>
      <section className="comments-heading"><div><h1>Saved Comments</h1><p>{savedComments.length} saved safely on this device.</p></div><button onClick={exportComments} disabled={!savedComments.length}>Save Comments File</button><button className="primary" disabled={!unsent.length || commentsSending} onClick={async () => {
        if (!requestWebhookConfigured()) {
          setCommentsNote(`${NO_WEBHOOK_MESSAGE} Your comments are still saved here. Nothing was lost.`);
          return;
        }
        setCommentsSending(true);
        setCommentsNote(`Sending ${unsent.length} comment${unsent.length === 1 ? "" : "s"} to the owner…`);
        let sent = 0;
        let failed = 0;
        try {
          for (const item of unsent) {
            const body = `**Reader comment** from ${item.readerName}
${item.exactFilename} — paragraph ${item.paragraphIndex + 1}, sentence ${item.sentenceIndex + 1}
"${item.anchorText}"
${item.transcriptionConfirmed}`;
            const clipped = body.length > 1800;
            if (await sendRequestToDiscord(clipped ? body.slice(0, 1750) + "\n… (the full comment is longer — kept on the reader's device)" : body)) {
              sent += 1;
              await saveComment({ ...item, submittedAt: new Date().toISOString() });
            } else {
              failed += 1;
            }
            await new Promise((resolve) => setTimeout(resolve, 350));
          }
          setSavedComments((await loadSavedComments()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
          setCommentsNote(failed
            ? `Sent ${sent}. ${failed} could not be sent — they stay marked unsent and will go next time.`
            : sent ? `Sent ${sent} comment${sent === 1 ? "" : "s"} to the owner.` : "The comments could not be sent — they are still saved here. Nothing was lost.");
        } finally {
          setCommentsSending(false);
        }
      }}>{commentsSending ? "Sending…" : unsent.length ? `Submit ${unsent.length} New Comment${unsent.length === 1 ? "" : "s"}` : "All Comments Sent"}</button></section>
      {commentsNote && <p className="board-hint">{commentsNote}</p>}
      <section className="comments-list">
        {savedComments.length === 0 && <div className="empty-state"><strong>No comments yet</strong><p>Comments you confirm while reading will appear here.</p></div>}
        {savedComments.map((item) => <SavedCommentCard key={item.id} comment={item} onDelete={async () => { await deleteComment(item.id); setSavedComments(await loadSavedComments()); }} />)}
      </section>
    </main>;
  }

  if (screen === "comment" && comment) {
    const recording = comment.status === "recording";
    return <main className="app-shell comment-shell">
      <header className="topbar"><span className="eyebrow">Reader Comment</span><span className="status-dot">Saved on this device</span></header>
      <section className="comment-heading">
        <p>{recording ? "Reading paused" : "Confirm your comment"}</p>
        <h1>{recording ? "Listening…" : "Did I capture that correctly?"}</h1>
        <blockquote>After: “{comment.anchorText}”</blockquote>
      </section>
      {recording ? <section className="recording-card">
        <div className="recording-pulse" aria-hidden="true" />
        <strong>Recording</strong>
        <p>{liveTranscript || "Speak naturally. Your original recording is preserved."}</p>
        <div className="silence-time"><span>Silence allowance</span><strong>{comment.silenceAllowanceSeconds} seconds</strong><small>{secondsRemaining} seconds remaining</small></div>
        <div className="comment-actions"><button className="add-time" onClick={addFiveSeconds}>+ Add 5 Seconds</button><button className="finish" onClick={finishComment}>Finish</button></div>
        <button className="discard-link" onClick={discardComment}>Cancel comment</button>
      </section> : <section className="confirmation-card">
        <label>Comment transcription<textarea value={comment.transcriptionConfirmed} onChange={(event) => updateCommentDraft({ transcriptionConfirmed: event.target.value })} rows={7} placeholder="Type the comment if automatic transcription is unavailable." /></label>
        <label>Comment type<select value={comment.category} onChange={(event) => updateCommentDraft({ category: event.target.value })}>{["General Comment", "Question", "Confusing", "Possible Error", "Favorite Part", "Character Issue", "Pacing Issue", "Continuity Issue"].map((category) => <option key={category}>{category}</option>)}</select></label>
        <CommentAudio blob={comment.audio} />
        <div className="comment-actions"><button className="discard" onClick={discardComment}>Discard</button><button className="finish" onClick={saveConfirmedComment}>Save Comment</button></div>
      </section>}
      <footer className="safe-status">{status}</footer>
    </main>;
  }

  if (screen === "reader" && document) {
    const current = document.segments[segmentIndex];
    const pageExactPath = document.localPath && /\.docx$/i.test(document.name)
      ? document.localPath.replace(/\.docx$/i, ".pdf")
      : null;
    const progress = document.segments.length ? Math.round(((segmentIndex + 1) / document.segments.length) * 100) : 0;
    const reactionLabel = reactionFlash ? (Object.keys(emotionColors) as (keyof typeof emotionColors)[]).find((key) => emotionColors[key] === reactionFlash.color) ?? "" : "";
    const reactionCardClass = reactionFlash ? `reaction-flash-${reactionLabel.toLowerCase().replace(/\s+/g, "-")}` : "";
    return (
      <main className="app-shell reader-shell">
        <header className="topbar">
          <button className="text-button" onClick={closeReader}>← Back</button>
          <span className="eyebrow">{activeProject().name}</span>
          <button className="who-chip" onClick={() => setScreen("profile")} title="Your profile">{readerName} · {roleLabel(role)}</button>
        </header>
        <section className="reader-heading">
          <p className="eyebrow">Chapter</p>
          <h1>{cleanTitle(document.name)}</h1>
          <div className="progress-track" aria-label={`${progress}% complete`}><span style={{ width: `${progress}%` }} /></div>
          <p className="progress-label">{progress}% complete · Sentence {segmentIndex + 1} of {document.segments.length}</p>
        </section>
        <div className="read-mode-toggle" role="group" aria-label="Reading mode">
          <button className={readMyself ? "" : "active"} onClick={() => setReadMyself(false)}>Narrated</button>
          <button className={readMyself ? "active" : ""} onClick={() => { player.current.stop(); setPlaying(false); setReadMyself(true); }}>Read myself</button>
        </div>
        {pageExactPath && !noPageExact
          // The page Word itself drew — filled headers, text boxes, 3D
          // lettering and all. Both tabs show the identical page at the
          // identical size; Narrated adds the line the voice is on.
          ? <article className={`reading-card self-read page-exact-card ${reactionCardClass}`}>
              <PageExactDocument
                localRelativePath={pageExactPath}
                highlightSentence={readMyself ? undefined : current?.text}
                onUnavailable={() => setNoPageExact(true)}
              />
            </article>
          : readMyself
          ? (document.localPath && /\.docx$/i.test(document.name)
            // No page-exact copy published for this chapter yet.
            ? <article className={`reading-card self-read word-faithful ${reactionCardClass}`}><WordDocument localRelativePath={document.localPath} /></article>
            : document.html
            ? <article className={`reading-card self-read word-styled ${reactionCardClass}`} dangerouslySetInnerHTML={{ __html: document.html }} />
            : <article className={`reading-card self-read ${reactionCardClass}`}>
                {Object.values(document.segments.reduce<Record<number, string[]>>((acc, segment) => {
                  (acc[segment.paragraphIndex] ??= []).push(segment.text);
                  return acc;
                }, {})).map((sentences, index) => <p key={index}>{sentences.join(" ")}</p>)}
              </article>)
          : <article className={`reading-card ${reactionCardClass}`} aria-live="polite">
              <p className="context">{document.segments[segmentIndex - 1]?.text}</p>
              <p className="current-sentence">{current?.text || "This file has no readable text."}</p>
              <p className="context">{document.segments[segmentIndex + 1]?.text}</p>
            </article>}
        <div
          ref={readerBarRef}
          className={`reader-floater ${readerBarVisible ? "visible" : ""}`}
          style={{
            left: readerBarPosition ? `${readerBarPosition.x}px` : undefined,
            top: readerBarPosition ? `${readerBarPosition.y}px` : undefined,
            right: readerBarPosition ? undefined : 12,
            bottom: readerBarPosition ? undefined : 12,
          }}
          onMouseEnter={() => { clearTimeout(barTimeout.current); setReaderBarVisible(true); }}
          onMouseLeave={() => { barTimeout.current = window.setTimeout(() => setReaderBarVisible(false), 6000); }}
          onMouseDown={(event) => {
            const target = event.target as HTMLElement | null;
            if (target && (target.closest("button") || target.closest("select") || target.closest("label"))) return;
            if (!readerBarRef.current) return;
            const bar = readerBarRef.current;
            const rect = bar.getBoundingClientRect();
            barDrag.current = { active: true, offsetX: event.clientX - rect.left, offsetY: event.clientY - rect.top };
            event.preventDefault();
          }}
        >
          <div className="reader-floater-inner">
            <div className="emotion-group">
              <button className="emotion-btn loved" onClick={() => void quickReaction("Loved It")} title="Loved It">♥</button>
              <button className="emotion-btn confused" onClick={() => void quickReaction("Confused")} title="Confused">?</button>
              <button className="emotion-btn scared" onClick={() => void quickReaction("Scared")} title="Scared">!</button>
              <button className="emotion-btn bored" onClick={() => void quickReaction("Bored")} title="Bored">−</button>
            </div>
            <div className="floater-divider" />
            <button onClick={() => moveByParagraph(-1)} title="Previous paragraph">◀◀</button>
            <button className="floater-primary" onClick={togglePlayback} title={playing ? "Pause" : "Continue"}>
              {playing ? "⏸" : "▶"}
            </button>
            <button onClick={() => void startComment()} title="Comment" disabled={!document.segments.length}>💬</button>
            <button onClick={() => { player.current.stop(); speakAt(segmentIndex); }} title="Repeat">↻</button>
            <button onClick={() => moveByParagraph(1)} title="Next paragraph">▶▶</button>
            <div className="floater-divider" />
            <button onClick={() => restartChapter()} title="Restart chapter">⟲</button>
            <label className="floater-label">Speed
              <select value={rate} onChange={(event) => {
                const next = Number(event.target.value);
                player.current.stop(); setPlaying(false); setRate(next);
                saveVoiceSettings(readerName || "local", { ...loadVoiceSettings(readerName || "local"), speechRate: next });
              }}>
                <option value="0.8">0.8</option><option value="1">1</option><option value="1.2">1.2</option>
              </select>
            </label>
            <label className="floater-label">Sleep
              <select value={sleepMinutes} onChange={(event) => {
                const minutes = Number(event.target.value);
                setSleepMinutes(minutes);
                sleepDeadline.current = minutes ? Date.now() + minutes * 60000 : 0;
                setStatus(minutes ? `Sleep Timer set — she stops in ${minutes} minutes and saves your place.` : "Sleep Timer off");
              }}>
                <option value="0">Off</option><option value="15">15</option><option value="30">30</option><option value="60">60</option>
              </select>
            </label>
          </div>
        </div>
        {(() => {
          const questions = questionsForChapter(chapterNumberFromName(document.name));
          return questions.length ? <section className="question-card">
            <h2>Questions From MaggotClaw About This Chapter</h2>
            {questions.map((question) => <button key={question} onClick={() => void startComment(`Answer — ${question.slice(0, 80)}`)}>{question}</button>)}
          </section> : null;
        })()}
        <footer className="safe-status">{status}</footer>
      </main>
    );
  }

  return (
    <main className="app-shell">
      <section className="home-toolbar page">
        <button className="pill-button chip" onClick={() => setScreen("home")}>← Back</button>
        <button className="pill-button chip" onClick={openSavedComments}>My Comments</button>
        <button className="pill-button chip" onClick={() => openSettingsFrom("library")}>Settings</button>
        {/* One button, because there was never a useful difference. Refresh
            only re-read the local folder, so unless a file had been dropped in
            by hand it appeared to do nothing at all — which is exactly how it
            was reported. Fetching already ends by re-reading, so the separate
            Refresh was doing the second half of this button's job on its own. */}
        {"__TAURI_INTERNALS__" in window
          ? <button className="pill-button chip" disabled={workspaceBusy || loading} onClick={() => {
              // The reader's own download door — Projects is gated, the shelf is not.
              void (async () => { await downloadWorkspace(); await refreshCopies(); })();
            }}>{workspaceBusy || loading ? "Updating…" : "Get The Latest Chapters"}</button>
          // In a browser there is nothing to download from, so re-reading what
          // is already here is the only thing this button could honestly do.
          : <button className="pill-button chip" onClick={refreshCopies} disabled={loading}>{loading ? "Loading…" : "Refresh"}</button>}
        <button className="who-chip" onClick={() => setScreen("profile")} title="Your profile">{readerName} · {roleLabel(role)}</button>
      </section>
      <header className="hero">
        <div><h1>Reader Mode</h1><p>{status}</p>
        {listeningLine(loadListeningStats(readerName)) && <p className="board-hint">{listeningLine(loadListeningStats(readerName))}</p>}</div>
      </header>
      {recoverable && <section className="recovery-banner"><div><strong>Unfinished comment found</strong><p>Your recording and reading position are safe on this device.</p></div><button onClick={resumeRecoverable}>Recover</button></section>}
      <section className="copy-grid">
        {shelf.map((copy) => {
          const open = isChapterUnlocked(copy.chapter, role, unlockedChapters);
          return <button
            className={`copy-card ${open ? "" : "locked"}`}
            key={copy.doc.localRelativePath}
            onClick={() => void openCopy(copy)}
            disabled={!open}
            title={open ? "Open this chapter" : "Not released yet"}
          >
            <img className="book-mark image-mark" src="/long-rot-icon.png" alt="" aria-hidden="true" />
            <span>
              <strong>Chapter {String(copy.chapter).padStart(2, "0")}{copy.title.startsWith("Chapter") ? "" : ` — ${copy.title}`}</strong>
              <small>{open ? `Read now · v${copy.version ?? "?"}` : "Locked — not released yet"}</small>
            </span>
            <span aria-hidden="true">{open ? "→" : "🔒"}</span>
          </button>;
        })}
        {shelf.length === 0 && <button className="copy-card demo" onClick={openDemo}>
          <span className="book-mark">01</span><span><strong>Sample Reader Copy</strong><small>Try without connecting</small></span><span aria-hidden="true">→</span>
        </button>}
      </section>
    </main>
  );
}

function Profile({ initial, role, onContinue, onCancel }: { initial: string; role: ProjectRole; onCancel?: () => void; onContinue: (info: { name: string; discordName: string; wantedRole: ProjectRole; nickname: string; pin: string; readingSpeed: number; details: ReaderProfile }) => void }) {
  const [name, setName] = useState(initial);
  const [answers, setAnswers] = useState<ProfileAnswers>(() => loadAnswers(initial || "local"));
  const { answered, total } = completeness(role, answers);
  const gaps = unanswered(role, answers);
  // What this role was asked that a plain reader never is, so a promotion
  // shows up as new questions instead of quietly appearing in a long list.
  const fresh = newlyAsked("reader", role);
  // A returning person's saved details come back with them — revisiting this
  // screen must never silently reset anything.
  const [nickname, setNicknameState] = useState(() => initial ? getNickname(initial) : "");
  const [discordName, setDiscord] = useState(() => initial ? getDiscordName(initial) : "");
  const [wantedRole, setWantedRole] = useState<ProjectRole>("reader");
  const [pin, setPin] = useState("");
  const [pinAgain, setPinAgain] = useState("");
  const [readingSpeed, setReadingSpeed] = useState(() => {
    const saved = initial ? loadVoiceSettings(initial).speechRate : 1;
    return [0.8, 1, 1.2, 1.4].includes(saved) ? saved : 1;
  });
  const [step, setStep] = useState(1);
  const [details, setDetails] = useState<ReaderProfile>(() => initial ? loadReaderProfile(initial) : { ...EMPTY_READER_PROFILE });
  const set = (changes: Partial<ReaderProfile>) => setDetails((current) => ({ ...current, ...changes }));
  const options: Array<{ value: ProjectRole; label: string; hint: string }> = [
    { value: "reader", label: "Reader", hint: "Read and comment — starts right now" },
    { value: "contributor", label: "Contributor", hint: "Suggest and propose changes — needs approval" },
    { value: "reviewer", label: "Reviewer", hint: "Review reader feedback and proposals — needs approval" },
    { value: "editor", label: "Editor", hint: "Work on the book itself — needs approval" },
    { value: "manager", label: "Editor / Manager", hint: "Work on the book and approve other people — needs approval" },
    { value: "support", label: "Technical Support", hint: "Keep the machinery running — needs approval" }
  ];
  // A returning profile already has its PIN; a brand-new one sets it here.
  const pinAlreadySet = Boolean(name.trim()) && hasProfilePin(name.trim());
  const pinOk = pinAlreadySet || (isValidPin(pin) && pin === pinAgain);
  const pinProblem = !pinAlreadySet && pin && (!isValidPin(pin) ? "The PIN is exactly four digits." : pin !== pinAgain ? "The two PINs do not match yet." : "");
  return <main className="app-shell profile-screen">
    {/* The same top row as everywhere else once there is a name to show. On
        first run there is nobody yet and nowhere to go back to. */}
    {onCancel && <header className="topbar">
      <button className="text-button" onClick={onCancel}>← Back</button>
      <span className="eyebrow">Your Profile</span>
      <span className="who-chip">{name || "Guest"} · {roleLabel(role)}</span>
    </header>}
    <BrandLogo compact />
    <div className="love-banner" role="status">Whatever you do, don't forget… <strong>MaggotClaw Loves You!!!</strong></div>
    <div className="step-row" aria-label={`Step ${step} of 3`}>
      {[1, 2, 3].map((n) => <span key={n} className={n === step ? "step-dot on" : n < step ? "step-dot done" : "step-dot"}>{n}</span>)}
    </div>

    {step === 1 && <>
      <p><strong>Who are you?</strong> Everyone starts as a Reader — anything more goes to MaggotClaw for approval, and you can read while you wait.</p>

      <label>Your name<input autoFocus value={name} onChange={(event) => setName(event.target.value)} /></label>
      <label>What should we call you? (optional)
        <input value={nickname} placeholder="A nickname, if you like one better" onChange={(event) => setNicknameState(event.target.value)} />
      </label>
      <label>Email address
        <input type="email" value={details.email} placeholder="so MaggotClaw can reach you" onChange={(event) => set({ email: event.target.value })} />
      </label>
      <label>Phone (optional)
        <input value={details.phone} placeholder="only if you want texts about new chapters" onChange={(event) => set({ phone: event.target.value })} />
      </label>
      <label>What state or part of the world are you in?
        <input value={details.where} placeholder="Louisiana, Ontario, Yorkshire…" onChange={(event) => set({ where: event.target.value })} />
      </label>
      <label>Your Discord name (for team messages)
        <input value={discordName} placeholder="Leave blank if you don't have one yet" onChange={(event) => setDiscord(event.target.value)} />
      </label>
      <button className="text-button" onClick={() => { void openDiscordWindow(); }}>Open Discord to sign in or create an account →</button>

      <button className="continue-profile" disabled={!name.trim()} onClick={() => setStep(2)}>Next</button>
    </>}

    {step === 2 && <>
      <p><strong>What do you read?</strong> This tells MaggotClaw whose eyes he's getting. Answer what you like and skip the rest.</p>

      <label>What do you usually read?
        <textarea rows={2} value={details.reads} placeholder="Horror, southern gothic, history, true crime, whatever's around…" onChange={(event) => set({ reads: event.target.value })} />
      </label>
      <label>Favourite authors
        <input value={details.authors} placeholder="Who do you always come back to?" onChange={(event) => set({ authors: event.target.value })} />
      </label>
      <label>Have you read for a writer before?
        <select value={details.betaBefore} onChange={(event) => set({ betaBefore: event.target.value })}>
          <option value="">— Choose one —</option>
          <option>No, this is my first time</option>
          <option>A little</option>
          <option>Yes, plenty</option>
        </select>
      </label>
      <label>How much do you usually read in a week?
        <select value={details.pace} onChange={(event) => set({ pace: event.target.value })}>
          <option value="">— Choose one —</option>
          <option>A few pages when I can</option>
          <option>An hour or two</option>
          <option>Several hours</option>
          <option>I read constantly</option>
        </select>
      </label>
      <label>Do you prefer being read to, or reading it yourself?
        <select value={details.prefers} onChange={(event) => set({ prefers: event.target.value })}>
          <option value="">— Choose one —</option>
          <option>Read to me</option>
          <option>I'll read it myself</option>
          <option>Both, depending on the day</option>
        </select>
      </label>
      <label>Anything you would rather not read? (this book is dark)
        <input value={details.avoid} placeholder="Tell MaggotClaw now and he'll warn you" onChange={(event) => set({ avoid: event.target.value })} />
      </label>
      <label>Who invited you?
        <input value={details.invitedBy} onChange={(event) => set({ invitedBy: event.target.value })} />
      </label>

      <div className="form-actions"><button onClick={() => setStep(1)}>← Back</button><button className="continue-profile" onClick={() => setStep(3)}>Next</button></div>
    </>}

    {step === 3 && <>
      <p><strong>How you'll use it.</strong> Last few.</p>

      <label>What do you want to do here?
        <select value={wantedRole} onChange={(event) => setWantedRole(event.target.value as ProjectRole)}>
          {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      </label>
      <small className="board-hint">{options.find((o) => o.value === wantedRole)?.hint}</small>

      <label>How fast should the narrator read to you?
        <select value={readingSpeed} onChange={(event) => setReadingSpeed(Number(event.target.value))}>
          <option value="0.8">Slower</option><option value="1">Normal</option><option value="1.2">Faster</option><option value="1.4">Much Faster</option>
        </select>
      </label>

      <label>Anything else MaggotClaw should know? (optional)
        <textarea rows={2} value={details.notes} onChange={(event) => set({ notes: event.target.value })} />
      </label>

      {pinAlreadySet
        ? <p className="board-hint">Your recovery PIN is already saved for this name.</p>
        : <>
            <label>Pick a four-digit PIN
              <input inputMode="numeric" maxLength={4} value={pin} placeholder="1234" onChange={(event) => setPin(event.target.value.replace(/\D/g, ""))} />
            </label>
            <label>Type the PIN again
              <input inputMode="numeric" maxLength={4} value={pinAgain} onChange={(event) => setPinAgain(event.target.value.replace(/\D/g, ""))} />
            </label>
            <small className="board-hint">Your name and PIN together identify you if you ever move to a new computer. The PIN itself is never stored or shared.</small>
            {pinProblem && <p className="update-status warn">{pinProblem}</p>}
          </>}
      <small className="board-hint">So MaggotClaw can cheer you on, the app shares how far you have read — never your comments until you choose to send them.</small>

      <div className="form-actions">
        <button onClick={() => setStep(2)}>← Back</button>
        <button className="continue-profile" disabled={!name.trim() || !pinOk} onClick={() => {
          // "Test Profile" is the local test identity with full owner controls —
          // nobody should wander into it by accident.
          if (name.trim() === "Test Profile" && !window.confirm("Test Profile is the local test identity with full owner controls on this computer. Is that really what you want?")) return;
          onContinue({ name, discordName, wantedRole, nickname, pin, readingSpeed, details });
        }}>Get Started</button>
      </div>
    </>}

    {/* Someone coming back to their own profile. The questions they see are
        the ones their role is actually asked — a promotion adds more, and
        those arrive genuinely unanswered rather than being quietly assumed. */}
    {onCancel && <section className="dash-section profile-answers">
      <h2>Your Profile</h2>
      <p className="board-hint">{gaps.length
        ? `${answered} of ${total} filled in. Nothing here is required — answer what you like.`
        : `All ${total} filled in. Change anything whenever you want.`}</p>
      {fresh.length > 0 && <p className="update-status ok">Being made {roleLabel(role)} added {fresh.length} new question{fresh.length === 1 ? "" : "s"}, marked below.</p>}
      {questionsFor(role).map((question) => {
        const isNew = fresh.some((q) => q.id === question.id);
        const value = answers[question.id] ?? "";
        const store = (next: string) => {
          const updated = { ...answers, [question.id]: next };
          setAnswers(updated); saveAnswers(name || "local", updated);
        };
        return <label key={question.id} className={isNew && !value.trim() ? "profile-q new" : "profile-q"}>
          {question.label}{isNew && <span className="new-chip">New</span>}
          {question.hint && <small>{question.hint}</small>}
          {question.kind === "choice"
            ? <select value={value} onChange={(event) => store(event.target.value)}>
                <option value="">—</option>
                {question.options?.map((option) => <option key={option} value={option}>{option}</option>)}
              </select>
            : question.kind === "long"
            ? <textarea rows={3} value={value} onChange={(event) => store(event.target.value)} />
            : <input value={value} onChange={(event) => store(event.target.value)} />}
        </label>;
      })}
    </section>}
  </main>;
}
// One project file in its own window: full text (or Word formatting), with
// read-highlighted-aloud. Several of these can be open side by side.
function FileWindow({ relative }: { relative: string }) {
  const [text, setText] = useState<string | null>(null);
  const [html, setHtml] = useState<string | null>(null);
  useEffect(() => {
    void (async () => {
      try {
        await applyActiveProject();
        if (/docx$/i.test(relative)) {
          const bytes = await invoke<number[]>("read_project_document_bytes", { localRelativePath: relative });
          const buffer = new Uint8Array(bytes).buffer;
          const mammoth = await import("mammoth/mammoth.browser");
          setText((await mammoth.extractRawText({ arrayBuffer: buffer })).value.trim());
          setHtml((await mammoth.convertToHtml({ arrayBuffer: buffer })).value);
        } else {
          // Old files were hard-wrapped at a fixed line width. Repair that on
          // every read: paragraphs flow to the window, blank lines stay.
          setText(unwrapHardLines(await invoke<string>("read_project_document", { localRelativePath: relative })));
        }
      } catch {
        setText("This file could not be opened from the local workspace.");
      }
    })();
  }, [relative]);
  const name = relative.split("/").pop() ?? relative;
  return <main className="app-shell file-window">
    <header className="topbar">
      <button className="text-button" onClick={() => { void closeCurrentWindow(); }}>← Back</button>
      <span className="eyebrow">{name}</span>
      <ReadSelectionButton />
    </header>
    {html ? <div className="doc-word" dangerouslySetInnerHTML={{ __html: html }} /> : text !== null ? <pre className="file-text">{text}</pre>
      : <div className="skel" aria-busy="true"><span className="skel-line w90" /><span className="skel-line w75" /><span className="skel-line w90" /><span className="skel-line w60" /><span className="sr-only">Loading</span></div>}
  </main>;
}

// Every downloaded file, with the owner's access rating beside it. The rating
// names the lowest role that needs the file; Download or Update obeys it on
// every machine once the owner publishes the ratings to Dropbox.
function WorkspaceFilesScreen({ role, readerName, client, onBack, onProfile }: { role: ProjectRole; readerName: string; client: LongRotMcpClient; onBack: () => void; onProfile: () => void }) {
  const isOwner = canPerform(role, "manage");
  const [docs, setDocs] = useState<ProjectDocument[]>([]);
  const [access, setAccess] = useState<FileAccessMap>(loadAccessMap);
  const [picks, setPicks] = useState<ChapterFileMap>(loadChapterFiles);
  const [changes, setChanges] = useState<ChangeLogMap>(loadChangeLog);
  // One file's history at a time; the list stays scannable.
  const [openLog, setOpenLog] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    void invoke<ProjectDocument[]>("list_project_documents")
      .then((files) => setDocs(files.sort((a, b) => a.localRelativePath.localeCompare(b.localRelativePath))))
      .catch(() => setNote("The local file list could not be read."));
    // Start from the shared ratings so this machine can never publish an
    // empty or stale map over the real one.
    void fetchSharedAccessMap(client).then(({ map }) => setAccess(map)).catch(() => undefined);
    void fetchSharedChapterFiles(client).then(setPicks).catch(() => undefined);
    void fetchSharedChangeLog(client).then(setChanges).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Which chapter this file could stand in for, if any. Only a Reader Copy is
  // offered — a blueprint or a draft is never what a reader opens.
  // What the file is for, in the author's own naming: A blueprint, B
  // development, P a draft part, R the copy readers open.
  const kindOf = (file: ProjectDocument): string => {
    const parsed = parseDoc(file);
    if (parsed.typeCode === "B") return "Blueprint";
    if (parsed.typeCode === "D") return "Chapter draft";
    if (parsed.typeCode === "P") return parsed.draftPart ? `Draft segment ${parsed.draftPart}` : "Draft segment";
    if (parsed.typeCode === "R") return "Reader copy";
    if (parsed.typeCode === "codex") return "Codex";
    if (parsed.typeCode === "master") return "Master codex";
    return "";
  };

  const chapterOf = (file: ProjectDocument): number | null => {
    const parsed = parseDoc(file);
    return parsed.typeCode === "R" ? parsed.chapter : null;
  };
  async function publish() {
    setBusy(true);
    try {
      await publishAccessMap(client);
      // The picks travel with the ratings: one Publish, one consistent story
      // on every machine about what downloads and what readers open.
      await publishChapterFiles(client);
      setNote("File Access Published — every machine now downloads by these ratings and opens the chapters you chose.");
    } catch (error) {
      setNote(error instanceof Error && error.message.includes("no ratings yet")
        ? error.message
        : "The ratings are saved on this computer, but your storage could not be reached to share them.");
    } finally {
      setBusy(false);
    }
  }
  async function publishLinks() {
    const creds = getDropboxCreds();
    if (!creds) { setNote("Reader Links need the project file keys — Settings → Owner → Project Files first."); return; }
    setBusy(true);
    try {
      await publishAccessMap(client).catch(() => undefined);
      await publishReaderLinks(client, creds, (progress) => setNote(progress.stage));
      setSharingWorks(true);
      setReaderLinksPublished(true);
      setNote("Reader Links published. Copy Messaging Key in Messages now carries read-only book downloads for friends.");
    } catch (error) {
      setNote(`${error instanceof Error ? error.message : "Reader Links could not be published."} Nothing readers already have was changed.`);
    } finally {
      setBusy(false);
    }
  }
  // Word makes a picture of every reader copy and it goes up beside the
  // chapter. Nothing else renders a filled header block or 3D lettering the
  // way Word does, so Word is asked to do it.
  async function publishPageExact() {
    const creds = getDropboxCreds();
    if (!creds) { setNote("Page-exact copies need the project file keys — Settings → Owner → Project Files first."); return; }
    const chapters = docs.filter((file) => parseDoc(file).typeCode === "R" && /\.docx$/i.test(file.dropboxPath));
    if (!chapters.length) { setNote("No downloaded reader copies to make page-exact copies from."); return; }
    setBusy(true);
    const done: string[] = [];
    const failed: string[] = [];
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      for (const [index, file] of chapters.entries()) {
        const name = file.dropboxPath.split("/").pop() ?? file.dropboxPath;
        setNote(`Asking Word for the page-exact copy of ${name} — ${index + 1} of ${chapters.length}`);
        try {
          const pdf = await invoke<string>("convert_document_to_pdf", { localRelativePath: file.localRelativePath });
          setNote(`Uploading the page-exact copy of ${name} — ${index + 1} of ${chapters.length}`);
          await invoke("dropbox_write_binary", {
            creds,
            path: file.dropboxPath.replace(/\.docx$/i, ".pdf"),
            localPath: pdf
          });
          done.push(name);
        } catch (error) {
          // One chapter Word chokes on must not stop the rest.
          failed.push(`${name} (${error instanceof Error ? error.message : "could not be made"})`);
        }
      }
      const summary = `Page-exact copies published for ${done.length} of ${chapters.length} chapters.`;
      setNote(failed.length
        ? `${summary} These were left as they were: ${failed.join("; ")}`
        : `${summary} Readers now see every chapter exactly as you built it in Word.`);
    } finally {
      setBusy(false);
    }
  }
  const levelLabel = (path: string) => ACCESS_LEVEL_LABELS.find((l) => l.value === (access[path] ?? "reader"))?.label ?? "Reader And Up";
  return <main className="app-shell project-shell">
    <header className="topbar"><button className="text-button" onClick={onBack}>← Back</button><span className="eyebrow">Downloadable Files</span><button className="who-chip" onClick={onProfile} title="Your profile">{readerName} · {roleLabel(role)}</button></header>
    {isOwner && <section className="form-actions">
      <button className="primary" onClick={() => void publish()} disabled={busy}>{busy ? "Publishing…" : "Publish File Access"}</button>
      <button className="primary" onClick={() => void publishLinks()} disabled={busy} title="Read-only links for friends — no keys leave your machine">{busy ? "Working…" : "Publish Reader Links"}</button>
      <button className="primary" onClick={() => void publishPageExact()} disabled={busy} title="Word makes a picture of each chapter so readers see your headers, boxes and lettering exactly">{busy ? "Working…" : "Publish Page-Exact Copies"}</button>
    </section>}
    {note && <p className="board-hint">{note}</p>}
    <section className="comments-list">
      {docs.length === 0 && <div className="empty-state"><strong>Nothing downloaded yet</strong><p>Run Download or Update in the workspace first.</p></div>}
      {/* One line per file. A long list is for scanning, so the name carries
          the row and everything else stays out of the way until wanted. */}
      {docs.map((file) => {
        const parts = file.localRelativePath.split(/[\\/]/);
        const name = parts[parts.length - 1];
        const folder = parts.length > 1 ? parts.slice(0, -1).join(" / ") : "";
        const history = changesFor(changes, file.dropboxPath);
        const chapter = chapterOf(file);
        return <article key={file.dropboxPath} className="file-row">
          <div className="file-line">
            <span className="file-name" title={file.localRelativePath}>
              {name}
              {folder && <small>{folder}</small>}
            </span>
            {/* Only on a wide window: the same row on a narrow one keeps the
                name, which is the part nobody can do without. */}
            {kindOf(file) && <span className="file-kind">{kindOf(file)}</span>}
            {/* A codex belongs to every project, so say so before someone
                rates one as if it were this project's own. */}
            {file.localRelativePath.startsWith(SHARED_FOLDER) && <span className="shared-chip">Shared</span>}
            {file.status !== "downloaded" && <span className="left-chip">Not Downloaded</span>}
            <span className="file-size">{file.byteCount ? `${Math.max(1, Math.round(file.byteCount / 1024))} KB` : ""}</span>
            {isOwner
              ? <>
                  {/* Who downloads this file, read at a glance instead of one
                      dropdown at a time. A block per role, lit for everyone who
                      gets the file — a chapter everyone reads is a full row, an
                      owner-only note is a single block. Clicking a block sets
                      the lowest role that needs it. */}
                  <span className={`access-ladder${(access[file.dropboxPath] ?? "reader") === "excluded" ? " excluded" : ""}`}
                    title={`Who downloads this file — ${levelLabel(file.dropboxPath)}`}>
                    {ROLE_ORDER.map((role_, index) => {
                      const current = access[file.dropboxPath] ?? "reader";
                      const floor = current === "excluded" ? -1 : ROLE_ORDER.indexOf(current as ProjectRole);
                      return <button
                        key={role_}
                        className={`access-block${floor >= 0 && index >= floor ? " on" : ""}`}
                        title={`${roleLabel(role_)} and up`}
                        onClick={() => setAccess(setFileAccess(file.dropboxPath, role_))}
                      />;
                    })}
                    <button
                      className={`access-block none${(access[file.dropboxPath] ?? "reader") === "excluded" ? " on" : ""}`}
                      title="Nobody needs this in the app"
                      onClick={() => setAccess(setFileAccess(file.dropboxPath, "excluded"))}
                    >✕</button>
                  </span>
                  <span className="access-said">{levelLabel(file.dropboxPath)}</span>
                  {/* Only a Reader Copy of a chapter can BE the chapter people open. */}
                  {chapter != null && <label className="file-pick" title={`Make this what readers open for Chapter ${chapter}`}>
                    <input
                      type="checkbox"
                      checked={picks[chapter] === file.dropboxPath}
                      onChange={(event) => setPicks(setChapterFile(chapter, event.target.checked ? file.dropboxPath : ""))}
                    /> Ch {chapter}
                  </label>}
                </>
              : <span className="file-access-flat">{levelLabel(file.dropboxPath)}</span>}
            {/* A working tool for people who change things — readers just read. */}
            {canPerform(role, "review") && history.length > 0 && <button
              className="log-toggle"
              title="Who changed this file"
              onClick={() => setOpenLog(openLog === file.dropboxPath ? "" : file.dropboxPath)}
            >{history.length} ⌄</button>}
          </div>
          {openLog === file.dropboxPath && <div className="change-log">
            {history.map((change) => <div key={`${change.who}-${change.at}`} className="change-line">
              <strong>{change.who}</strong>
              <time>{new Date(change.at).toLocaleString()}</time>
              {change.note && <em>"{change.note}"</em>}
            </div>)}
          </div>}
        </article>;
      })}
    </section>
  </main>;
}

// The Human Maker: the author's prose-audit bench. Runs his own Human Maker
// codex against a chapter, entirely on this computer, and reports every
// mechanical tell in his numbering — then hands the findings to the AI for the
// Ok Go rewrite.
function HumanMakerScreen({ readerName, role, onBack, onProfile }: { readerName: string; role: ProjectRole; onBack: () => void; onProfile: () => void }) {
  // Defaults to whichever AI he normally talks to, but can be redirected for
  // one audit without disturbing that setting.
  const [sendTo, setSendTo] = useState<"claude" | "codex" | "chatgpt" | "antigravity" | "focused">(() => {
    // "auto" is a valid everyday setting but means nothing here — the audit
    // has to name where it is going, so fall back to Claude.
    const target = loadVoiceSettings(localStorage.getItem("long-rot-reader-name") || "local").target;
    return target === "codex" || target === "chatgpt" || target === "antigravity" ? target : "claude";
  });
  const [docs, setDocs] = useState<ProjectDocument[]>([]);
  const [chosen, setChosen] = useState("");
  const [text, setText] = useState("");
  const [report, setReport] = useState<AuditReport | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [showDirective, setShowDirective] = useState(false);

  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    void invoke<ProjectDocument[]>("list_project_documents")
      .then((files) => setDocs(files.filter((f) => f.status === "downloaded" && /\.(txt|md)$/i.test(f.localRelativePath))))
      .catch(() => undefined);
  }, []);

  async function loadChapter(relative: string) {
    setChosen(relative);
    setReport(null);
    if (!relative) { setText(""); return; }
    setBusy(true);
    try {
      setText(unwrapHardLines(await invoke<string>("read_project_document", { localRelativePath: relative })));
      setNote("");
    } catch {
      setNote("That file could not be opened from the local workspace.");
    } finally {
      setBusy(false);
    }
  }

  function runAudit() {
    if (!text.trim()) { setNote("Pick a chapter or paste some prose first."); return; }
    setReport(auditProse(text));
    setNote("");
  }

  async function copyForAI() {
    if (!report) return;
    const brief = auditForAI(report, chosen ? chosen.split("/").pop()! : "this passage");
    try {
      await navigator.clipboard?.writeText(brief);
      setNote("Audit copied. Paste it to Claude with the passage and say Ok Go for the humanizing pass.");
    } catch {
      setNote("The clipboard was not available.");
    }
  }

  // Straight into the AI's own window — the same plumbing the OK GO button and
  // the Talk screen already use, so no copying and pasting. The passage still
  // waits for OK GO before anything is rewritten.
  async function sendToAI() {
    if (!report) return;
    const brief = auditForAI(report, chosen ? chosen.split("/").pop()! : "this passage");
    setBusy(true);
    try {
      const adapter = createConversationAdapter(sendTo);
      if (!adapter.sendMessage) throw new Error("This computer cannot type into another program.");
      await adapter.sendMessage(brief);
       const targetLabel = sendTo === "chatgpt" ? "ChatGPT"
         : sendTo === "codex" ? "Codex"
         : sendTo === "antigravity" ? "Antigravity IDE"
         : sendTo === "focused" ? "the focused program"
         : "Claude";
       setNote(`Audit sent to ${targetLabel}. Say Ok Go there for the humanizing pass.`);
    } catch (error) {
      setNote(`${message(error)} The audit was not sent — use Copy Audit instead.`);
    } finally {
      setBusy(false);
    }
  }

  const grouped = report
    ? [...new Map(report.findings.map((f) => [f.category, report.findings.filter((x) => x.category === f.category)])).entries()]
    : [];

  return <main className="app-shell project-shell">
    <header className="topbar">
      <button className="text-button" onClick={onBack}>← Back</button>
      <span className="eyebrow">Human Maker</span>
      <button className="who-chip" onClick={onProfile} title="Your profile">{readerName} · {roleLabel(role)}</button>
    </header>
    <section className="projects-heading">
      <h1>Human Maker</h1>
      <p>The de-machine filter from your own codex, run on this computer. Nothing leaves the machine.</p>
    </section>

    <section className="dash-section">
      <button className="text-button" onClick={() => setShowDirective(!showDirective)}>{showDirective ? "▾" : "▸"} The Ward Directive And Your Standing Rules</button>
      {showDirective && <div className="directive-box">
        <p><strong>Ward Directive:</strong> Lyrical prose rooted in Southern storytelling. Raw emotional honesty — tender and brutally honest. Mythic undercurrents in the ordinary. Beauty inside imperfection. Intimate sensory language; emotion breathes through the narrative rather than being announced. Musical sentences whose rhythm rises and breaks. Grounded in this place and community, reaching toward universal truth. Elevated, never pretentious.</p>
        <p><strong>Description density:</strong> dial at 4 — a few sharp sensory details, then move on.</p>
        <p><strong>Name clarity:</strong> in crowded scenes use names, never an ambiguous "he" or "she".</p>
        <p><strong>Mark time:</strong> state plainly when time passes, so the reader always knows when they are.</p>
        <p className="board-hint">The filter never bans a technique outright — it bans the mechanical, compulsive, uniform use of it. Once a chapter is style; every page is a fingerprint.</p>
      </div>}
    </section>

    <section className="dash-section">
      <h2>What Am I Auditing?</h2>
      <label>A chapter from your workspace
        <select value={chosen} onChange={(event) => void loadChapter(event.target.value)}>
          <option value="">— Choose a file, or paste below —</option>
          {docs.map((doc) => <option key={doc.localRelativePath} value={doc.localRelativePath}>{doc.localRelativePath}</option>)}
        </select>
      </label>
      <label>Or paste the prose
        <textarea rows={8} value={text} placeholder="Paste a passage here…" onChange={(event) => { setText(event.target.value); setReport(null); }} />
      </label>
      <div className="form-actions">
          <button className="primary" disabled={busy || !text.trim()} onClick={runAudit}>{busy ? "Opening…" : "Run The Audit"}</button>
          {report && <>
            <button className="primary" onClick={() => void sendToAI()} disabled={busy}>Send Audit To {sendTo === "codex" ? "Codex" : sendTo === "antigravity" ? "Antigravity IDE" : sendTo === "focused" ? "Focused box" : "Claude"}</button>
          {/* Sending somewhere else this once must not change the everyday
              choice in Settings, so this picker is its own thing. */}
          <label className="send-target">Send to<select value={sendTo} onChange={(event) => setSendTo(event.target.value as "claude" | "codex" | "chatgpt" | "antigravity" | "focused")}>
            <option value="claude">Claude</option>
            <option value="chatgpt">ChatGPT</option>
            <option value="codex">Codex</option>
            <option value="antigravity">Antigravity IDE</option>
            <option value="focused">Focused box</option>
          </select></label>
          <button onClick={() => void copyForAI()}>Copy Audit Instead</button>
        </>}
      </div>
      {note && <p className="board-hint">{note}</p>}
    </section>

    {report && <>
      <section className="workspace-card">
        <div><span>Verdict</span><strong>{report.score}/100</strong><small>{report.verdict}</small></div>
        <div><span>The passage</span><strong>{report.stats.words.toLocaleString()} words</strong><small>{report.stats.sentences} sentences · {report.stats.paragraphs} paragraphs · average {report.stats.avgSentenceWords} words a sentence</small></div>
        <div><span>Rhythm</span><strong>Spread {report.stats.sentenceVariety}</strong><small>Under about 4 reads mechanical · {report.stats.emDashesPer1000} em-dashes per 1,000 words · {report.stats.singleLineParagraphs} single-line paragraphs</small></div>
      </section>

      <section className="dash-section">
        <h2>Tells Found <span className="pending-badge">{report.findings.length}</span></h2>
        {report.findings.length === 0
          ? <div className="empty-state"><strong>No mechanical tells caught</strong><p>Now read it aloud against the checklist below — the tells that matter most are the ones no machine can see.</p></div>
          : grouped.map(([category, items]) => <div key={category} className="tell-group">
              <h3>{category}</h3>
              {items.map((finding, index) => <article key={`${finding.tell}-${index}`} className={`tell-card ${finding.severity}`}>
                <div className="comment-meta"><span>Tell {finding.tell} · {finding.title}</span><span className={`sev ${finding.severity}`}>{finding.severity === "high" ? "Strong" : finding.severity === "medium" ? "Clear" : "Light"}</span></div>
                <p>{finding.detail}</p>
                {finding.excerpt && <blockquote>“{finding.excerpt}”</blockquote>}
                <small><strong>Fix:</strong> {finding.fix}</small>
              </article>)}
            </div>)}
      </section>

      <section className="dash-section">
        <h2>Read Aloud For These</h2>
        <p className="board-hint">No rule engine can catch these — they are the ones that decide whether the prose has a person behind it. Read the passage aloud and judge each.</p>
        <ul className="request-list">
          {report.checklist.map((item) => <li key={item.n} className="request-card">
            <div className="request-who"><strong>Tell {item.n} · {item.title}</strong><span>{item.category}</span></div>
            <p className="request-reason">{item.fix}</p>
          </li>)}
        </ul>
      </section>
    </>}
  </main>;
}

function CodeBox({ label, code, hint }: { label: string; code: string; hint: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard?.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch { /* clipboard unavailable */ }
  }
  return <div className="code-box">
    <span className="code-label">{label}</span>
    <code className="code-value">{code}</code>
    <div className="code-actions">
      <button className="primary tiny" onClick={() => void copy()}>{copied ? "Copied ✓" : "Copy code"}</button>
      <small>{hint}</small>
    </div>
  </div>;
}

function RequestAccess({ role, code, webhookSet, onSend, onCancel }: { role: ProjectRole; code: string; webhookSet: boolean; onSend: (role: ProjectRole, reason: string) => void; onCancel: () => void }) {
  // Offer only roles above the current one — you cannot request less, and you
  // cannot request the owner role (that stays with the author).
  const options = ROLE_ORDER.filter((r) => ROLE_ORDER.indexOf(r) > ROLE_ORDER.indexOf(role) && r !== "administrator");
  // Default to the gentlest step up — nobody should accidentally ask the
  // owner for Technical Support powers.
  const [requested, setRequested] = useState<ProjectRole>(options[0] ?? "contributor");
  const [reason, setReason] = useState("");

  if (code) {
    return <main className="app-shell settings-panel">
      <p className="eyebrow">Request Access</p><h1>Send this to the owner</h1>
      {!webhookSet && <p className="update-status warn">{NO_WEBHOOK_MESSAGE}</p>}
      <p>Copy the code below and send it to the owner any way you like — text, email, chat. They approve it and send you back an unlock code.</p>
      <CodeBox label="Your request code" code={code} hint="Send it to the owner, then use “Enter unlock code” when they reply." />
      <div className="form-actions"><button className="primary" onClick={onCancel}>Done</button></div>
    </main>;
  }

  return <main className="app-shell settings-panel">
    <p className="eyebrow">Request Access</p><h1>Ask For More Access</h1>
    <p>You are a <strong>{roleLabel(role)}</strong>. Your request goes to the owner for approval — access is never granted automatically.</p>
    <label>Access you're requesting<select value={requested} onChange={(event) => setRequested(event.target.value as ProjectRole)}>
      {options.map((r) => <option key={r} value={r}>{roleLabel(r)}</option>)}
    </select></label>
    {!webhookSet && <p className="update-status warn">No Discord webhook is set on this computer, so the request will not reach the owner by itself. You will get a code to send them yourself.</p>}
    <label>Why do you need it? (optional)<textarea rows={4} value={reason} placeholder="A short note helps the owner decide." onChange={(event) => setReason(event.target.value)} /></label>
    <div className="form-actions"><button onClick={onCancel}>Cancel</button><button className="primary" disabled={!options.length} onClick={() => onSend(requested, reason)}>Send request</button></div>
  </main>;
}

function RedeemUnlock({ name, onRedeem, onCancel }: { name: string; onRedeem: (code: string) => string; onCancel: () => void }) {
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  return <main className="app-shell settings-panel">
    <p className="eyebrow">Unlock Access</p><h1>Enter your unlock code</h1>
    <p>Paste the unlock code the owner sent you. It was issued to <strong>{name}</strong>.</p>
    <label>Unlock code<textarea rows={3} value={code} placeholder="MCG-KEY-…" onChange={(event) => { setCode(event.target.value); setError(""); }} /></label>
    {error && <p className="update-status warn">{error}</p>}
    <div className="form-actions"><button onClick={onCancel}>Cancel</button><button className="primary" disabled={!code.trim()} onClick={() => setError(onRedeem(code))}>Unlock</button></div>
  </main>;
}

function OwnerDashboard({ requests, onDecide, onDismiss, onBack, client, onReleasesChanged, onProfile }: { requests: AccessRequest[]; onDecide: (id: string, approve: boolean) => void; onDismiss: (id: string) => void; onBack: () => void; client: LongRotMcpClient; onReleasesChanged: (released: number[]) => void; onProfile: () => void }) {
  const [pasted, setPasted] = useState("");
  const [incoming, setIncoming] = useState<ReturnType<typeof parseRequestCode>>(null);
  const [codeError, setCodeError] = useState("");
  const [granted, setGranted] = useState<{ name: string; role: ProjectRole; code: string } | null>(null);
  const [pastedRole, setPastedRole] = useState<ProjectRole | null>(null);

  function readCode() {
    const parsed = parseRequestCode(pasted);
    if (!parsed) { setCodeError("That request code was not recognised. Check it was copied in full."); setIncoming(null); return; }
    setCodeError("");
    setGranted(null);
    setIncoming(parsed);
  }

  const [inbox, setInbox] = useState<DiscordRequestMessage[]>([]);
  // The dashboard checks Discord by itself the moment it opens.
  useEffect(() => { if (discordReadingConfigured()) void checkDiscord(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  const [inboxBusy, setInboxBusy] = useState(false);
  const [inboxNote, setInboxNote] = useState("");
  const [links, setLinks] = useState<Array<{ name: string; ok: boolean; detail: string }>>([]);
  const [checkingLinks, setCheckingLinks] = useState(false);

  // Each one is a real request. Being unable to ask is reported as its own
  // answer rather than quietly counting as working.
  async function checkConnections() {
    setCheckingLinks(true);
    const found: Array<{ name: string; ok: boolean; detail: string }> = [];
    try {
      await client.listFolder();
      found.push({ name: "Project files", ok: true, detail: "Reachable." });
    } catch {
      found.push({ name: "Project files", ok: false, detail: "Cannot be reached. Check the keys in Settings." });
    }
    const creds = getDropboxCreds();
    if (!creds) found.push({ name: "Sharing", ok: false, detail: "No project keys saved on this computer yet." });
    else {
      try {
        const { invoke } = await import("@tauri-apps/api/core");
        const able = await invoke<boolean>("dropbox_sharing_available", { creds });
        found.push(able
          ? { name: "Sharing", ok: true, detail: "Reader Links and updates can be shared." }
          : { name: "Sharing", ok: false, detail: "Permission missing. Show Me How has the steps." });
      } catch {
        found.push({ name: "Sharing", ok: false, detail: "Could not be checked just now." });
      }
    }
    if (!discordReadingConfigured()) {
      found.push({ name: "Discord", ok: false, detail: "One-way only. Requests arrive but cannot be read back." });
    } else {
      try {
        await fetchDiscordRequests();
        found.push({ name: "Discord", ok: true, detail: "Two-way. Requests and approvals travel by themselves." });
      } catch {
        found.push({ name: "Discord", ok: false, detail: "Configured, but the channel could not be read." });
      }
    }
    setLinks(found);
    setCheckingLinks(false);
  }
  const [grantRoles, setGrantRoles] = useState<Record<string, ProjectRole>>({});
  const [released, setReleased] = useState<number[]>(loadUnlockedChapters);
  const [releaseBusy, setReleaseBusy] = useState(false);
  const [releaseNote, setReleaseNote] = useState("");
  const [scheduled, setScheduled] = useState(loadScheduledReleases);
  const [scheduleChapter, setScheduleChapter] = useState("");
  const [scheduleDate, setScheduleDate] = useState("");
  const [pronunciations, setPronunciations] = useState<Pronunciation[]>(loadPronunciations);
  const [pronunSay, setPronunSay] = useState("");
  const [pronunAs, setPronunAs] = useState("");
  const [questionChapter, setQuestionChapter] = useState("");
  const [questionText, setQuestionText] = useState("");
  const [questionMap, setQuestionMap] = useState(loadChapterQuestions);
  // Releasing a chapter and choosing which file readers open for it are the
  // same decision, so both are made here rather than on two different screens.
  const [chapterPicks, setChapterPicks] = useState<ChapterFileMap>(loadChapterFiles);
  const [pickable, setPickable] = useState<ProjectDocument[]>([]);
  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    void invoke<ProjectDocument[]>("list_project_documents")
      .then((list) => setPickable(list.filter((file) => file.status === "downloaded")))
      .catch(() => setPickable([]));
  }, []);
  const progressReports = latestProgressReports();

  function addSchedule() {
    const chapter = Number(scheduleChapter);
    if (!Number.isInteger(chapter) || chapter < 1 || !/^\d{4}-\d{2}-\d{2}$/.test(scheduleDate)) return;
    const next = [...scheduled.filter((s) => s.chapter !== chapter), { chapter, on: scheduleDate }].sort((a, b) => a.chapter - b.chapter);
    setScheduled(next);
    saveScheduledReleases(next);
    setScheduleChapter("");
    setScheduleDate("");
  }

  function addPronunciation() {
    if (!pronunSay.trim() || !pronunAs.trim()) return;
    const next = [...pronunciations.filter((p) => p.say.toLowerCase() !== pronunSay.trim().toLowerCase()), { say: pronunSay.trim(), as: pronunAs.trim() }];
    setPronunciations(next);
    savePronunciations(next);
    setPronunSay("");
    setPronunAs("");
  }

  function saveQuestions() {
    const chapter = Number(questionChapter);
    if (!Number.isInteger(chapter) || chapter < 1) return;
    const questions = questionText.split("\n").map((q) => q.trim()).filter(Boolean);
    const next = { ...questionMap };
    if (questions.length) next[String(chapter)] = questions;
    else delete next[String(chapter)];
    setQuestionMap(next);
    saveChapterQuestions(next);
    setQuestionText("");
    setQuestionChapter("");
  }

  function toggleRelease(chapter: number) {
    const next = released.includes(chapter)
      ? released.filter((n) => n !== chapter)
      : [...released, chapter].sort((a, b) => a - b);
    setReleased(next);
    saveUnlockedChapters(next);
    onReleasesChanged(next);
  }

  async function publishReleaseList() {
    setReleaseBusy(true);
    try {
      await publishReleases(client);
      // The list and the picks travel together: a chapter released without
      // saying which file it is would open the wrong one, or nothing.
      await publishChapterFiles(client);
      setReleaseNote("Published. Every reader's app picks the new list up when it next opens.");
    } catch {
      setReleaseNote("The list is saved on this computer, but your storage could not be reached to share it. Try again in a moment.");
    } finally {
      setReleaseBusy(false);
    }
  }

  async function checkDiscord() {
    setInboxBusy(true);
    setInboxNote("");
    try {
      const found = await fetchDiscordRequests();
      setInbox(found);
      setInboxNote(found.length ? "" : "No new requests waiting on Discord.");
    } catch (error) {
      setInboxNote(message(error));
    } finally {
      setInboxBusy(false);
    }
  }

  async function decideDiscordRequest(item: DiscordRequestMessage, approve: boolean, chosenRole?: ProjectRole) {
    const parsed = parseRequestCode(item.code);
    if (!parsed) { setInboxNote("That message's code is damaged — handle it by hand in Discord."); return; }
    if (approve) {
      // The owner's choice wins over whatever they asked for.
      const role = chosenRole ?? grantRoles[item.messageId] ?? parsed.requestedRole;
      // Codes posted into the shared channel never carry the messaging key —
      // the key travels privately via Copy Messaging Key in Messages.
      const unlock = makeUnlockCode({ name: parsed.name, role });
      recordJoin(parsed.name, "", role);
      const posted = await postRoleGrant(parsed.name, roleLabel(role), unlock);
      setInboxNote(posted
        ? `Approved. ${parsed.name} is now ${roleLabel(role)} — their app unlocks itself, nothing to copy.`
        : "Approved, but Discord could not be reached — the request stays in the inbox; send the code by hand.");
      if (!posted) {
        setGranted({ name: parsed.name, role, code: unlock });
        // Not marked handled: if the owner walks away, the request comes back
        // on the next check instead of vanishing unanswered.
        return;
      }
    } else {
      // The person on the other machine deserves to hear a no, not silence.
      void postUnlockDecline(parsed.name);
      setInboxNote(`Declined ${parsed.name}'s request. They were told in Discord.`);
    }
    markMessageHandled(item.messageId);
    setInbox((current) => current.filter((entry) => entry.messageId !== item.messageId));
  }

  return <main className="app-shell dashboard-shell">
    <header className="topbar"><button className="text-button" onClick={onBack}>← Back</button><span className="eyebrow">Dashboard</span><button className="who-chip" onClick={onProfile} title="Your profile">{(localStorage.getItem("long-rot-reader-name") || "Owner")} · Author / Owner</button></header>

    <section className="dash-section">
      <h2>Requests From Discord</h2>
      {discordReadingConfigured()
        ? <>
            <p className="board-hint">Pulls new access requests straight out of your Discord channel. Approving posts the unlock code back automatically.</p>
            <div className="form-actions"><button className="primary" onClick={() => void checkDiscord()} disabled={inboxBusy}>{inboxBusy ? "Checking…" : "Check Discord"}</button></div>
            {inboxNote && <p className="board-hint">{inboxNote}</p>}
            {inbox.map((item) => {
              const parsed = parseRequestCode(item.code);
              return <div key={item.messageId} className="request-card">
                {/* Nothing is decided — it comes back on the next Check Discord. */}
                <button className="request-dismiss" title="Not now — close this" aria-label={`Close the request from ${parsed?.name ?? item.author}`}
                  onClick={() => setInbox(inbox.filter((other) => other.messageId !== item.messageId))}>✕</button>
                <div className="request-who"><strong>{parsed?.name ?? item.author}</strong><span>{parsed ? `${roleLabel(parsed.currentRole)} → ${roleLabel(parsed.requestedRole)}` : "unreadable request"}</span></div>
                {parsed?.reason && <p className="request-reason">"{parsed.reason}"</p>}
                <time>{item.sentAt ? new Date(item.sentAt).toLocaleString() : ""} · via Discord ({item.author})</time>
                <div className="request-actions">
                  <label>Make them<select value={grantRoles[item.messageId] ?? parsed?.requestedRole ?? "reader"} onChange={(event) => setGrantRoles({ ...grantRoles, [item.messageId]: event.target.value as ProjectRole })}>
                    {ROLE_ORDER.filter((r) => r !== "administrator").map((r) => <option key={r} value={r}>{roleLabel(r)}</option>)}
                  </select></label>
                  <button className="danger" onClick={() => void decideDiscordRequest(item, false)}>Deny</button>
                  <button className="primary" onClick={() => void decideDiscordRequest(item, true)}>Approve</button>
                </div>
              </div>;
            })}
          </>
        : <p className="board-hint">Add the bot key and channel ID in Settings → Owner to see requests here without leaving the app.</p>}
    </section>

    <section className="dash-section">
      <h2>Approve Someone On Another Computer</h2>
      <p className="board-hint">Paste the request code they sent you. Approving produces an unlock code to send back — that is what raises their access on their machine.</p>
      <label>Their request code<textarea rows={3} value={pasted} placeholder="MCG-REQ-…" onChange={(event) => { setPasted(event.target.value); setCodeError(""); }} /></label>
      {codeError && <p className="update-status warn">{codeError}</p>}
      <div className="form-actions"><button className="primary" disabled={!pasted.trim()} onClick={readCode}>Read code</button></div>

      {incoming && !granted && <div className="request-card">
        {/* Clears the card and the box, ready for the next code. */}
        <button className="request-dismiss" title="Not now — close this" aria-label={`Close the request from ${incoming.name}`}
          onClick={() => { setIncoming(null); setPasted(""); setPastedRole(null); }}>✕</button>
        <div className="request-who"><strong>{incoming.name}</strong><span>{roleLabel(incoming.currentRole)} → {roleLabel(incoming.requestedRole)}</span></div>
        {incoming.reason && <p className="request-reason">"{incoming.reason}"</p>}
        <div className="request-actions">
          <label>Make them<select value={pastedRole ?? incoming.requestedRole} onChange={(event) => setPastedRole(event.target.value as ProjectRole)}>
            {ROLE_ORDER.filter((r) => r !== "administrator").map((r) => <option key={r} value={r}>{roleLabel(r)}</option>)}
          </select></label>
          <button className="danger" onClick={() => { setIncoming(null); setPasted(""); setPastedRole(null); }}>Deny</button>
          <button className="primary" onClick={() => {
            const role = pastedRole ?? incoming.requestedRole;
            recordJoin(incoming.name, "", role);
            const unlock = makeUnlockCode({ name: incoming.name, role, messaging: ownerMessagingPayload() });
            void postRoleGrant(incoming.name, roleLabel(role), unlock);
            setGranted({ name: incoming.name, role, code: unlock });
          }}>Approve</button>
        </div>
      </div>}

      {granted && <CodeBox
        label={`Unlock code for ${granted.name} — ${roleLabel(granted.role)}`}
        code={granted.code}
        hint={`Only needed if their app cannot reach Discord. Normally their app unlocks itself — send this if they say it did not.`}
      />}
    </section>

    <section className="dash-section">
      <h2>Awaiting Approval <span className="pending-badge">{requests.length}</span></h2>
      {requests.length === 0
        ? <div className="empty-state"><strong>Nothing waiting</strong><p>When someone requests more access, it appears here.</p></div>
        : <ul className="request-list">{requests.map((r) => <li key={r.id} className="request-card">
            <button className="request-dismiss" title="Not now — close this" aria-label={`Close the request from ${r.name}`} onClick={() => onDismiss(r.id)}>✕</button>
            <div className="request-who"><strong>{r.name}</strong><span>{roleLabel(r.currentRole)} → {roleLabel(r.requestedRole)}</span></div>
            {r.reason && <p className="request-reason">"{r.reason}"</p>}
            <time>{new Date(r.createdAt).toLocaleString()}</time>
            <div className="request-actions"><button className="danger" onClick={() => onDecide(r.id, false)}>Deny</button><button className="primary" onClick={() => onDecide(r.id, true)}>Approve</button></div>
          </li>)}</ul>}
    </section>

    <section className="dash-section">
      <h2>Released Chapters</h2>
      <p className="board-hint">Tick the chapters readers may open. Publish shares the list so every reader's app picks it up the next time it opens.</p>
      <div className="release-rows">
        {Array.from({ length: Math.max(12, ...released.map((n) => n + 2)) }, (_, i) => i + 1).map((chapter) => {
          // Every chapter carries its picker, released or not — choosing the
          // file is often what you do before you let anyone see it.
          const chosen = chapterPicks[chapter] ?? "";
          const suggested = pickable.find((file) => {
            const parsed = parseDoc(file);
            return parsed.chapter === chapter && parsed.typeCode === "R";
          });
          return <div key={chapter} className="release-row">
            <label className={released.includes(chapter) ? "release-chip on" : "release-chip"}>
              <input type="checkbox" checked={released.includes(chapter)} onChange={() => toggleRelease(chapter)} />
              {String(chapter).padStart(2, "0")}
            </label>
            <select
              className="release-pick"
              value={chosen}
              title={`Which file readers open for Chapter ${chapter}`}
              onChange={(event) => setChapterPicks(setChapterFile(chapter, event.target.value))}
            >
              <option value="">{suggested
                ? `Newest by itself — ${suggested.localRelativePath.split(/[\/]/).pop()}`
                : "Newest by itself — nothing downloaded for this chapter"}</option>
              {pickable.map((file) => <option key={file.dropboxPath} value={file.dropboxPath}>
                {file.localRelativePath.split(/[\/]/).pop()}
              </option>)}
            </select>
          </div>;
        })}
      </div>
      <p className="board-hint">Or put a chapter on the calendar — it unlocks itself on that day.</p>
      <div className="pronun-row">
        <input value={scheduleChapter} inputMode="numeric" placeholder="Chapter" style={{ maxWidth: 90 }} onChange={(event) => setScheduleChapter(event.target.value.replace(/\D/g, ""))} />
        <input type="date" value={scheduleDate} onChange={(event) => setScheduleDate(event.target.value)} />
        <button className="primary tiny" disabled={!scheduleChapter || !scheduleDate} onClick={addSchedule}>Schedule</button>
      </div>
      {scheduled.length > 0 && <div className="release-grid">{scheduled.map((s) => <label key={s.chapter} className="release-chip">
        {String(s.chapter).padStart(2, "0")} · {s.on}
        <button className="text-button tiny-remove" style={{ position: "static", transform: "none" }} onClick={() => { const next = scheduled.filter((x) => x.chapter !== s.chapter); setScheduled(next); saveScheduledReleases(next); }}>✕</button>
      </label>)}</div>}
      <div className="form-actions"><button className="primary" disabled={releaseBusy} onClick={() => void publishReleaseList()}>{releaseBusy ? "Publishing…" : "Publish Releases To Every Reader"}</button></div>
      {releaseNote && <p className="board-hint">{releaseNote}</p>}
    </section>

    <section className="dash-section">
      <h2>Reader Progress</h2>
      {progressReports.length === 0
        ? <div className="empty-state"><strong>No progress reports yet</strong><p>As friends read, their furthest chapter appears here — refreshed whenever Messages refreshes.</p></div>
        : <ul className="request-list">{progressReports.map((report) => <li key={report.author} className="request-card">
            <div className="request-who"><strong>{report.author}</strong><span>{report.text}</span></div>
            <time>{report.at ? new Date(report.at).toLocaleString() : ""}</time>
          </li>)}</ul>}
    </section>

    <section className="dash-section">
      <h2>Narrator Pronunciations</h2>
      <p className="board-hint">Teach the voice your invented names once. Publish Reader Links to carry them to every reader's narrator.</p>
      {pronunciations.map((entry) => <div key={entry.say} className="pronun-row">
        <input value={entry.say} readOnly />
        <input value={entry.as} readOnly />
        <button className="text-button" onClick={() => { const next = pronunciations.filter((p) => p.say !== entry.say); setPronunciations(next); savePronunciations(next); }}>✕</button>
      </div>)}
      <div className="pronun-row">
        <input value={pronunSay} placeholder="Written (Louvenia)" onChange={(event) => setPronunSay(event.target.value)} />
        <input value={pronunAs} placeholder="Spoken (loo-VEE-nee-ah)" onChange={(event) => setPronunAs(event.target.value)} />
        <button className="primary tiny" disabled={!pronunSay.trim() || !pronunAs.trim()} onClick={addPronunciation}>Add</button>
      </div>
    </section>

    <section className="dash-section">
      <h2>End-Of-Chapter Questions</h2>
      <p className="board-hint">Two or three per chapter, one per line. Readers are asked when they finish; answers arrive as comments. Publish Reader Links to share.</p>
      {Object.entries(questionMap).map(([chapter, questions]) => <div key={chapter} className="request-card">
        <div className="request-who"><strong>Chapter {chapter}</strong><span>{questions.length} question{questions.length === 1 ? "" : "s"}</span></div>
        <div className="request-actions">
          <button onClick={() => { setQuestionChapter(chapter); setQuestionText(questions.join("\n")); }}>Edit</button>
          <button onClick={() => { const next = { ...questionMap }; delete next[chapter]; setQuestionMap(next); saveChapterQuestions(next); }}>Remove</button>
        </div>
      </div>)}
      <div className="pronun-row">
        <input value={questionChapter} inputMode="numeric" placeholder="Chapter" style={{ maxWidth: 90 }} onChange={(event) => setQuestionChapter(event.target.value.replace(/\D/g, ""))} />
      </div>
      <label>Questions (one per line)<textarea className="grows" rows={4} value={questionText} placeholder={"Did you trust Vina here?\nWhere did you get bored?"} onChange={(event) => setQuestionText(event.target.value)} /></label>
      <div className="form-actions"><button className="primary" disabled={!questionChapter} onClick={saveQuestions}>Save Chapter Questions</button></div>
    </section>

    {/* A sentence saying a thing is on is not the same as the thing being on.
        These are asked, not assumed, and a red line means it is really down. */}
    <section className="dash-section">
      <h2>Connections</h2>
      <div className="form-actions">
        <button className="primary" disabled={checkingLinks} onClick={() => { void checkConnections(); }}>{checkingLinks ? "Checking…" : "Check Connections"}</button>
      </div>
      {links.length === 0 && !checkingLinks && <p className="board-hint">Press Check Connections to see what is really working.</p>}
      {links.map((link) => <div key={link.name} className="link-row">
        <span className={link.ok ? "link-dot on" : "link-dot off"} aria-hidden="true" />
        <strong>{link.name}</strong>
        <span>{link.detail}</span>
      </div>)}
    </section>

    <footer className="safe-status">{status}</footer>
  </main>;
}

// One audio player per recording, with its object URL cleaned up on unmount —
// building the URL inline in a render leaks one per keystroke.
function CommentAudio({ blob }: { blob: Blob | null }) {
  const [audioUrl] = useState(() => blob?.size ? URL.createObjectURL(blob) : null);
  useEffect(() => () => { if (audioUrl) URL.revokeObjectURL(audioUrl); }, [audioUrl]);
  if (!audioUrl) return null;
  return <audio controls src={audioUrl}>Your browser cannot play this recording.</audio>;
}

function SavedCommentCard({ comment, onDelete }: { comment: ReaderComment; onDelete?: () => void }) {
  const [audioUrl] = useState(() => comment.audio?.size ? URL.createObjectURL(comment.audio) : null);
  useEffect(() => () => { if (audioUrl) URL.revokeObjectURL(audioUrl); }, [audioUrl]);
  return <article className="saved-comment">
    <div className="comment-meta"><span>{comment.category}</span>{comment.submittedAt && <span className="update-status ok">Sent To The Owner</span>}<time>{new Date(comment.createdAt).toLocaleString()}</time></div>
    <h2>{cleanTitle(comment.exactFilename)}</h2>
    <blockquote>“{comment.anchorText}”</blockquote>
    <p>{comment.transcriptionConfirmed}</p>
    <small>Paragraph {comment.paragraphIndex + 1}, sentence {comment.sentenceIndex + 1} · Submitted by {comment.readerName}</small>
    {onDelete && <button className="text-button comment-delete" onClick={() => { if (window.confirm("Delete this comment? This cannot be undone.")) void onDelete(); }}>Delete</button>}
    {audioUrl && <audio controls src={audioUrl}>Your browser cannot play this recording.</audio>}
  </article>;
}

function Settings({ initial, voiceOnly, onSave, onCancel, onRequestAccess, onEnterCode, onProfile }: { initial: ConnectionSettings; voiceOnly: boolean; onSave: (value: ConnectionSettings) => void; onCancel: () => void; onRequestAccess: () => void; onEnterCode: () => void; onProfile: () => void }) {
  const [endpoint, setEndpoint] = useState(initial.endpoint);
  const [bearerToken, setBearerToken] = useState(initial.bearerToken);
  const profile = localStorage.getItem("long-rot-reader-name") || "local";
  const [voice, setVoice] = useState<VoiceSettings>(() => loadVoiceSettings(profile));
  // What the panel shows follows the role being VIEWED — the point of View As
  // is to see what they see, and keys and owner tools are exactly what a reader
  // must not be shown.
  const isOwner = canPerform(profileRole(profile), "manage");
  // The switch itself follows the real role, or borrowing a reader's view would
  // take away the means to stop.
  const canSwitchView = canPerform(realProfileRole(profile), "manage");
  const viewAs = getViewAs();
  const [webhook, setWebhook] = useState(getRequestWebhook);
  const [botToken, setBotTokenState] = useState(getBotToken);
  const [channelId, setChannelIdState] = useState(getRequestsChannelId);
  const [relayChannel, setRelayChannelState] = useState(getRelayChannelId);
  const savedDropbox = getDropboxCreds();
  const [dropboxKey, setDropboxKey] = useState(savedDropbox?.appKey ?? "");
  const [dropboxSecret, setDropboxSecret] = useState(savedDropbox?.appSecret ?? "");
  const [dropboxRefresh, setDropboxRefresh] = useState(savedDropbox?.refreshToken ?? "");
  const [dropboxNote, setDropboxNote] = useState("");
  const [shareHumanMaker, setShareHumanMaker] = useState<string[]>(humanMakerNames);
  // Only people who could actually use it: the Human Maker needs upload
  // authority, and the owner already has it without being on any list.
  const humanMakerPeople = loadPeople()
    .filter((person) => canPerform(person.role, "upload") && !canPerform(person.role, "manage"))
    .sort((a, b) => a.name.localeCompare(b.name));
  const [settingsNote, setSettingsNote] = useState("");
  const [voiceFile, setVoiceFile] = useState(chosenVoice);
  const [voiceNote, setVoiceNote] = useState("");
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [installedVoices, setInstalledVoices] = useState<string[]>([VOICES[0].file]);
  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    void import("@tauri-apps/api/core")
      .then(({ invoke }) => invoke<string[]>("installed_piper_voices"))
      .then(setInstalledVoices)
      .catch(() => undefined);
  }, []);

  async function importFromBridge() {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const found = await invoke<{ appKey: string; appSecret: string; refreshToken: string }>("read_bridge_env");
      setDropboxKey(found.appKey);
      setDropboxSecret(found.appSecret);
      setDropboxRefresh(found.refreshToken);
      setDropboxNote("Keys imported from the bridge. Press Save to keep them.");
    } catch (error) {
      setDropboxNote(message(error));
    }
  }
  function updateVoice(changes: Partial<VoiceSettings>) { setVoice((current) => ({ ...current, ...changes })); }
  // A cleared or nonsense number must never save: 0 seconds of silence would
  // send a message after the very first word.
  const bounded = (value: number, min: number, max: number, fallback: number) =>
    Number.isFinite(value) && value >= min && value <= max ? value : fallback;
  function saveAll() {
    saveVoiceSettings(profile, {
      ...voice,
      silenceSeconds: bounded(voice.silenceSeconds, 0.5, 30, 2),
      addSeconds: bounded(voice.addSeconds, 1, 120, 5)
    });
    if (isOwner) {
      setRequestWebhook(webhook);
      setBotToken(botToken);
      setRequestsChannelId(channelId);
      setRelayChannelId(relayChannel);
    }
    if (dropboxKey.trim() && dropboxSecret.trim() && dropboxRefresh.trim()) {
      setDropboxCreds({ appKey: dropboxKey, appSecret: dropboxSecret, refreshToken: dropboxRefresh });
    } else if (!dropboxKey.trim() && !dropboxSecret.trim() && !dropboxRefresh.trim()) {
      setDropboxCreds(null);
    }
    onSave({ endpoint: endpoint.trim() || defaultSettings.endpoint, bearerToken });
  }
  return <main className="app-shell settings-panel">
    <header className="topbar">
      <button className="text-button" onClick={onCancel}>← Back</button>
      <span className="eyebrow">Settings</span>
      <button className="who-chip" onClick={onProfile} title="Your profile">{profile} · {roleLabel(profileRole(profile))}</button>
    </header>
    <p>Saved for {profile} on this computer when you press Save.</p>
    <section className="appearance-card"><h2>Appearance</h2><ThemeSwitch /></section>
    {voiceOnly && <>
    <p className="eyebrow">Voice Companion</p>
    <label>Talk to<select value={voice.target} onChange={(event) => updateVoice({ target: event.target.value as VoiceSettings["target"] })}>          <option value="claude">Claude</option><option value="chatgpt">ChatGPT</option><option value="codex">Codex</option><option value="antigravity">Antigravity IDE</option><option value="current">Current Window</option><option value="focused">Focused box</option></select></label>
    <label>Send after silence<input type="number" min="0.5" max="30" step="0.5" value={voice.silenceSeconds} onChange={(event) => updateVoice({ silenceSeconds: Number(event.target.value) })} /></label>
    <label>Add Time button<input type="number" min="1" max="120" step="1" value={voice.addSeconds} onChange={(event) => updateVoice({ addSeconds: Number(event.target.value) })} /></label>
    {/* One voice ships in the installer; the rest are fetched once, so a
        friend's download is not swollen by voices they never chose. */}
    <label>Reading voice<select value={voiceFile} onChange={(event) => {
      const file = event.target.value;
      setVoiceFile(file); setChosenVoice(file); setVoiceNote("");
      if (!installedVoices.includes(file)) setVoiceNote(`${voiceByFile(file)?.name} is not on this computer yet — press Get This Voice.`);
    }}>
      {VOICES.map((voice) => <option key={voice.file} value={voice.file}>
        {voice.name} · {voice.accent}{installedVoices.includes(voice.file) ? "" : ` (${voice.megabytes} MB to fetch)`}
      </option>)}
    </select></label>
    <p className="board-hint">{voiceByFile(voiceFile)?.note} Every voice runs on this computer, with no charge and nothing sent anywhere.</p>
    {!installedVoices.includes(voiceFile) && <div className="form-actions">
      <button className="primary" disabled={voiceBusy} onClick={() => {
        const urls = voiceUrls(voiceFile);
        if (!urls) { setVoiceNote("That voice cannot be fetched."); return; }
        setVoiceBusy(true);
        setVoiceNote(`Fetching ${voiceByFile(voiceFile)?.name}. This happens once — it works offline afterwards.`);
        void import("@tauri-apps/api/core")
          .then(({ invoke }) => invoke<number>("download_piper_voice", { fileName: voiceFile, modelUrl: urls.model, configUrl: urls.config }))
          .then((bytes) => {
            setInstalledVoices((current) => [...current, voiceFile]);
            setVoiceNote(`${voiceByFile(voiceFile)?.name} is ready — ${Math.round(bytes / 1048576)} MB. It will read to you from now on.`);
          })
          .catch((error) => setVoiceNote(`${message(error)} The voice you had is still in place.`))
          .finally(() => setVoiceBusy(false));
      }}>{voiceBusy ? "Fetching…" : "Get This Voice"}</button>
    </div>}
    {voiceNote && <small className="board-hint">{voiceNote}</small>}
    <label>Reading speed<select value={voice.speechRate} onChange={(event) => updateVoice({ speechRate: Number(event.target.value) })}><option value="0.65">Slow storyteller</option><option value="0.8">Slower</option><option value="1">Normal</option><option value="1.2">Faster</option><option value="1.4">Much faster</option></select></label>
    <label className="check-setting"><input type="checkbox" checked={voice.readRepliesAutomatically} onChange={(event) => updateVoice({ readRepliesAutomatically: event.target.checked })} /> Read replies automatically</label>
    <label className="check-setting"><input type="checkbox" checked={voice.listenAfterReading} onChange={(event) => updateVoice({ listenAfterReading: event.target.checked })} /> Listen again after reading</label>
    <label className="check-setting"><input type="checkbox" checked={voice.skipContentBoxes} onChange={(event) => updateVoice({ skipContentBoxes: event.target.checked })} /> Skip code and output boxes</label>
    <label className="check-setting"><input type="checkbox" checked={voice.includeStoryContext} onChange={(event) => updateVoice({ includeStoryContext: event.target.checked })} /> Send story context with my words (who mentioned names are, from the codex)</label>
    </>}
    {!voiceOnly && <>
    {canSwitchView && <>
      <hr/><p className="eyebrow">View The App As Someone Else</p>
      <label>View the app as<select value={viewAs ?? "administrator"} onChange={(event) => {
        const option = event.target.value as ProjectRole;
        setViewAs(option === "administrator" ? null : option);
        window.location.reload();
      }}>
        {(["administrator", "support", "manager", "editor", "reviewer", "contributor", "reader"] as ProjectRole[]).map((option) => <option key={option} value={option}>{roleLabel(option)}</option>)}
      </select></label>
      <p className="board-hint">See every screen the way they see it. Click your name on the main page to come back.</p>
    </>}
    {!isOwner && <>
      <hr/><p className="eyebrow">Your Access</p>
      <p className="board-hint">You are a {roleLabel(realProfileRole(profile))}. Ask MaggotClaw for more and your app unlocks itself once he approves — there is nothing to copy or paste.</p>
      <div className="form-actions">
        <button onClick={onRequestAccess}>Ask For More Access</button>
        <button onClick={onEnterCode}>I Was Sent A Code</button>
      </div>
    </>}
    <hr/><p className="eyebrow">Your Settings</p>
    <p className="board-hint">Windows ties settings to the app's identity, so an update can leave them out of reach. This carries them across — and to a new computer.</p>
    <div className="form-actions">
      <button onClick={() => {
        void import("@tauri-apps/api/core")
          .then(({ invoke }) => invoke<string>("export_settings", { contents: JSON.stringify(collectSettings(), null, 1) }))
          .then((where) => { setSettingsBackedUp(true); setSettingsNote(`Saved to ${where}. Keep it private — it holds your keys.`); })
          .catch(() => setSettingsNote("The settings file could not be saved."));
      }}>Export My Settings</button>
      <button onClick={() => {
        void import("@tauri-apps/api/core")
          .then(({ invoke }) => invoke<string>("import_settings"))
          .then((text) => {
            const bundle = JSON.parse(text) as Record<string, string>;
            const restored = applySettings(bundle);
            setSettingsNote(restored
              ? `Restored ${restored} settings — ${describeBundle(bundle)}. Close and reopen the app to see everything.`
              : "That file held nothing this app recognises.");
          })
          .catch((error) => setSettingsNote(message(error)));
      }}>Import My Settings</button>
    </div>
    {settingsNote && <small className="board-hint">{settingsNote}</small>}
    <hr/><p className="eyebrow">Updates</p>
    <UpdateChecker configurable />
    {isOwner && <>
      <hr/><p className="eyebrow">Owner — Human Maker</p>
      <p className="board-hint">Your prose bench stays yours. Tick anyone you want to hand it to — trusting one editor is not the same as trusting every editor.</p>
      {humanMakerPeople.length === 0
        ? <p className="board-hint">Nobody is an editor yet. Approve someone first and they will appear here.</p>
        : <fieldset className="role-picker compact"><legend>Who may use the Human Maker</legend>
            {humanMakerPeople.map((person) => <label key={person.name} className={humanMakerAllows(shareHumanMaker, person.name) ? "role-option picked" : "role-option"}>
              <input
                type="checkbox"
                checked={humanMakerAllows(shareHumanMaker, person.name)}
                onChange={(event) => {
                  // Ticking anyone by name retires the old all-editors
                  // setting: from here the list is the whole truth.
                  const base = shareHumanMaker.filter((n) => n !== LEGACY_EVERYONE);
                  const next = event.target.checked
                    ? [...base, person.name]
                    : base.filter((n) => n.trim().toLowerCase() !== person.name.trim().toLowerCase());
                  setShareHumanMaker(next);
                  setHumanMakerNames(next);
                }}
              />
              <span><strong>{person.name}</strong><small>{roleLabel(person.role)}</small></span>
            </label>)}
          </fieldset>}
      {humanMakerSharedWithEveryEditor() && <p className="update-status warn">Every editor can use it at the moment, carried over from an older version. Tick names above to narrow it to particular people.</p>}
      <small className="board-hint">Off by default — the prose bench is yours alone. Turn it on to hand it to a trusted editor.</small>
      <hr/><p className="eyebrow">Owner — Access Requests Via Discord</p>
      <label>Discord webhook for the requests channel
        <input value={webhook} placeholder="https://discord.com/api/webhooks/…" onChange={(event) => setWebhook(event.target.value)} autoComplete="off" />
      </label>
      {webhook && !isDiscordWebhook(webhook) && <small className="update-status warn">That does not look like a Discord webhook address.</small>}
      {webhook && isDiscordWebhook(webhook) && <small className="update-status ok">Access requests will arrive in your Discord channel automatically.</small>}
      {!webhook.trim() && <small className="update-status warn">No webhook is set. Access requests, feedback and comments from this computer will not reach Discord until one is pasted here.</small>}
      <label>Discord bot key (lets the app read the requests channel)
        <input type="password" value={botToken} placeholder="Paste the bot token from the Discord Developer Portal" onChange={(event) => setBotTokenState(event.target.value)} autoComplete="off" />
      </label>
      <label>Requests channel ID
        <input value={channelId} placeholder="Right-click the channel → Copy Channel ID" onChange={(event) => setChannelIdState(event.target.value)} autoComplete="off" />
      </label>
      <label>Team chat channel ID (rooms and direct messages travel here)
        <input value={relayChannel} placeholder="Uses the requests channel unless you set one" onChange={(event) => setRelayChannelState(event.target.value)} autoComplete="off" />
      </label>
      <small className="board-hint">These Discord details are stored when you press Save — Cancel leaves them untouched.</small>
      <hr/><p className="eyebrow">Owner — Project Files (Dropbox)</p>
      <p className="board-hint">With these keys saved, the app reads and writes the project files itself — the bridge no longer needs to be running, here or on anyone else's computer. Copy Messaging Key in Messages carries them to your friends.</p>
      <div className="form-actions"><button onClick={() => void importFromBridge()}>Import From The Bridge</button></div>
      <label>Dropbox app key
        <input value={dropboxKey} onChange={(event) => setDropboxKey(event.target.value)} autoComplete="off" />
      </label>
      <label>Dropbox app secret
        <input type="password" value={dropboxSecret} onChange={(event) => setDropboxSecret(event.target.value)} autoComplete="off" />
      </label>
      <label>Dropbox refresh token
        <input type="password" value={dropboxRefresh} onChange={(event) => setDropboxRefresh(event.target.value)} autoComplete="off" />
      </label>
      {dropboxNote && <small className="board-hint">{dropboxNote}</small>}
      {filesDirectConfigured() && <small className="update-status ok">Direct file access is on — downloads and uploads work without the bridge.</small>}
      {discordReadingConfigured() && <small className="update-status ok">Two-way Discord is on: the Dashboard can pull requests and post approvals.</small>}
    </>}
    {/* Technical plumbing stays with the owner and technical support — a
        reader can only break their own downloads with it. */}
    {canPerform(realProfileRole(profile), "manage") && <>
      <hr/><p className="eyebrow">Advanced Connection</p>
      <label>Connection address<input value={endpoint} onChange={(event) => setEndpoint(event.target.value)} /></label>
      {endpoint.trim() !== defaultSettings.endpoint && <button className="text-button" onClick={() => setEndpoint(defaultSettings.endpoint)}>Reset To The Standard Address</button>}
      <label>Temporary bearer credential<input type="password" value={bearerToken} onChange={(event) => setBearerToken(event.target.value)} autoComplete="off" /></label>
    </>}
    </>}
    <div className="form-actions"><button onClick={onCancel}>Cancel</button><button className="primary" onClick={saveAll}>Save</button></div>
  </main>;
}

// When the owner's machine has the bot key, approvals carry the team messaging
// connection along inside the unlock code — one paste sets everything up.
function ownerMessagingPayload(): { botToken: string; channelId: string } | undefined {
  return messagingConnected() ? { botToken: getBotToken(), channelId: getRelayChannelId() } : undefined;
}

function cleanTitle(name: string): string {
  return name.replace(/\.(txt|docx)$/i, "").replace(/\s+v\d+(?:\.\d+)*$/i, "");
}

// "C07-R Chapter 07 …" or "Chapter 7 …" → 7. Null when a file has no chapter.
function chapterNumberFromName(name: string): number | null {
  const match = /^C(\d{1,2})\b/i.exec(name) ?? /Chapter\s+(\d{1,2})\b/i.exec(name);
  return match ? Number(match[1]) : null;
}

// What went wrong, in the words of whatever went wrong.
//
// Tauri rejects with the Rust side's plain `Err(String)`, not an Error object,
// so `instanceof Error` was false for every failure coming out of Windows —
// and all twenty places that report an error said "The project connection
// failed" instead. Reading out loud said it. Word conversions said it. None of
// them had anything to do with the project connection, and the real reason,
// which was always specific, never reached the screen.
function message(error: unknown): string {
  if (typeof error === "string" && error.trim()) return error.trim();
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  if (error && typeof error === "object") {
    const carried = (error as { message?: unknown }).message;
    if (typeof carried === "string" && carried.trim()) return carried.trim();
  }
  return "Something went wrong, and nothing was changed.";
}
