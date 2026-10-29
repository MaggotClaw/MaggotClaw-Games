import { invoke } from "@tauri-apps/api/core";
import { LongRotMcpClient, type ProjectEntry } from "./mcp";
import { fetchSharedAccessMap, roleMayDownload, accessMapPath } from "./fileAccess";
import { activeProject, isSharedFile } from "./projects";
import type { ProjectRole } from "./permissions";

export interface WorkspaceStatus {
  workspacePath: string;
  initialized: boolean;
  downloadedFiles: number;
  pendingBinaryFiles: number;
  lastDownloadAt: string | null;
  uploadEnabled: boolean;
}

export interface DownloadProgress {
  stage: string;
  completed: number;
  total: number;
  skipped: number;
}

const TEXT_EXTENSIONS = new Set([
  "txt", "md", "markdown", "json", "jsonl", "csv", "tsv", "yaml", "yml",
  "xml", "html", "htm", "css", "js", "jsx", "ts", "tsx", "rs", "ps1",
  "log", "ini", "toml"
]);

// Documents worth having on the reader's machine. Anything outside both lists
// (images, video, archives) stays skipped: downloading it would cost time and
// disk for something the app cannot show anyway.
const DOCUMENT_EXTENSIONS = new Set(["docx", "doc", "rtf", "odt", "pdf"]);

// Only Word documents can have their words pulled out for the AI Context copy.
const isWordDocument = (name: string) => /\.docx$/i.test(name);

// Extracts the readable prose from a downloaded .docx and files it in
// "03 AI Context", so a Word chapter is as usable by Claude as a text one.
// A failure here never fails the download — the document itself is already safe.
async function writeWordAiContext(dropboxPath: string, localRelativePath: string): Promise<void> {
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    const bytes = await invoke<number[]>("read_project_document_bytes", { localRelativePath });
    const mammoth = await import("mammoth/mammoth.browser");
    const buffer = new Uint8Array(bytes).buffer;
    const text = (await mammoth.extractRawText({ arrayBuffer: buffer })).value.trim();
    if (text) await invoke("save_project_ai_context", { dropboxPath, content: text });
  } catch { /* the document downloaded; only its AI copy is missing */ }
}

export interface LocalBookSync {
  folder: string;
  added: number;
  updated: number;
  unchanged: number;
  removed: number;
  leftOut: string[];
  wordDocuments: string[];
}

// Brings the book folder on this computer into the workspace: new and changed
// files are copied in (old copies kept in Backups), files gone from the folder
// are tucked into Backups/Removed, and every Word chapter gets its readable
// AI Context copy. The book folder itself is only read, never changed.
export async function updateFromBookFolder(
  folder: string,
  onProgress: (progress: DownloadProgress) => void
): Promise<DownloadProgress> {
  await initializeWorkspace();
  onProgress({ stage: "Reading the book folder…", completed: 0, total: 0, skipped: 0 });
  const result = await invoke<LocalBookSync>("sync_local_book", { folder });
  const words = result.wordDocuments;
  for (let i = 0; i < words.length; i++) {
    onProgress({ stage: `Reading the words out of ${words[i].split("/").pop()}`, completed: i, total: words.length, skipped: 0 });
    await writeWordAiContext(words[i], words[i].slice("local:".length));
  }
  const changed = result.added + result.updated;
  const summary = `Book folder read: ${result.added} new, ${result.updated} updated, ${result.unchanged} already current, ${result.removed} moved to Backups because they left the folder.`;
  const leftOut = result.leftOut.length ? ` Left out ${result.leftOut.length} empty or title-only file${result.leftOut.length === 1 ? "" : "s"}.` : "";
  const done = { stage: summary + leftOut, completed: changed, total: changed + result.unchanged, skipped: result.leftOut.length };
  onProgress(done);
  return done;
}

export interface VaultBackup {
  lastBackupAt: string;
  lastBackupLocal: string;
  bookFolder: string;
  files: number;
  bytes: number;
  copied: number;
  settingsSaved: boolean;
  snapshot: string | null;
  fingerprint: string;
  programVersion: string;
  chapters?: Array<{ chapter: string; file: string | null; words: number }>;
  totalWords?: number;
  history?: Array<{ at: string; totalWords: number }>;
}

// Owner, 2026-10-29: a finished chapter is about 10,000 words. The meter is
// red under half of that, yellow until it gets there, green once it does.
export const CHAPTER_WORD_TARGET = 10000;

export function wordMeterLevel(words: number): "red" | "yellow" | "green" {
  if (words >= CHAPTER_WORD_TARGET) return "green";
  return words >= CHAPTER_WORD_TARGET / 2 ? "yellow" : "red";
}

// Copies the book folder and settings to D:\Instar Backup (the VaultMag drive)
// and makes a dated zip when something changed. Only the Backup button calls
// this: there is no schedule.
export function backupToVault(folder: string, settings: string): Promise<VaultBackup> {
  return invoke("backup_to_vault", { folder, settings });
}

export function lastVaultBackup(): Promise<VaultBackup | null> {
  return invoke("last_vault_backup");
}

export function workspaceStatus(): Promise<WorkspaceStatus> {
  return invoke("project_workspace_status");
}

export function initializeWorkspace(): Promise<WorkspaceStatus> {
  return invoke("initialize_project_workspace");
}

export function openWorkspace(): Promise<void> {
  return invoke("open_project_workspace");
}

export async function downloadProject(
  client: LongRotMcpClient,
  role: ProjectRole,
  onProgress: (progress: DownloadProgress) => void
): Promise<DownloadProgress> {
  await initializeWorkspace();
  // The owner's file ratings decide what this role actually needs, so a
  // Reader's machine is never buried under files meant for editors. If the
  // ratings cannot be read at all, non-owners stop rather than silently
  // downloading everything unrated.
  const access = await fetchSharedAccessMap(client);
  if (!access.shared && role !== "administrator" && role !== "support" && !Object.keys(access.map).length) {
    throw new Error("The file permissions could not be read, so nothing was downloaded. Try again in a moment.");
  }
  const project = activeProject();
  const everything = await collectFiles(client, project.dropboxRoot, onProgress);
  // The shared library above the project: the codices every project draws on,
  // including the ID Registry the story context is built from. Only the files
  // sitting directly in it — its sub-folders are the other projects.
  const shared = await collectSharedFiles(client, project.sharedRoot, onProgress);
  everything.push(...shared.files);
  const files = everything.filter((file) =>
    file.path !== accessMapPath() && roleMayDownload(access.map, file.path, role));
  const withheld = everything.length - files.length;

  // What this machine already has, so unchanged files can be skipped instead
  // of re-downloaded — an everyday Update takes seconds, not minutes.
  const known = new Map<string, string>();
  const knownPaths = new Set<string>();
  try {
    for (const doc of await invoke<Array<{ dropboxPath: string; revisionId: string | null }>>("list_project_documents")) {
      knownPaths.add(doc.dropboxPath);
      if (doc.revisionId) known.set(doc.dropboxPath, doc.revisionId);
    }
  } catch { /* fresh workspace */ }

  let completed = 0;
  let skipped = 0;
  let unchanged = 0;
  const failures: string[] = [];
  for (const file of files) {
    try {
      const extension = file.name.includes(".") ? file.name.split(".").pop()!.toLowerCase() : "";
      // Files with no extension are almost always plain text notes.
      if (extension && !TEXT_EXTENSIONS.has(extension)) {
        if (!DOCUMENT_EXTENSIONS.has(extension)) {
          // Pictures, video, archives: nothing the app can show, so they are
          // noted and left on Dropbox rather than filling up the machine.
          await invoke("record_project_binary_file", { dropboxPath: file.path });
          skipped += 1;
          onProgress({ stage: `Left ${file.name} on Dropbox; the app cannot open that kind of file`, completed, total: files.length, skipped });
          continue;
        }
        if (!client.canDownloadBinaries()) {
          await invoke("record_project_binary_file", { dropboxPath: file.path });
          skipped += 1;
          onProgress({ stage: `Skipped ${file.name}; Word documents need the direct Dropbox connection`, completed, total: files.length, skipped });
          continue;
        }
        const documentRevision = await client.currentRevision(file.path);
        if (documentRevision && known.get(file.path) === documentRevision) {
          unchanged += 1;
          onProgress({ stage: `${file.name} is already current`, completed, total: files.length, skipped });
          continue;
        }
        onProgress({ stage: `Downloading ${file.name}`, completed, total: files.length, skipped });
        const saved = await client.downloadBinary(file.path, documentRevision);
        if (isWordDocument(file.name)) await writeWordAiContext(file.path, saved.localRelativePath);
        completed += 1;
        onProgress({ stage: `Saved ${file.name}`, completed, total: files.length, skipped });
        continue;
      }
      const revisionBefore = await client.currentRevision(file.path);
      if (revisionBefore && known.get(file.path) === revisionBefore) {
        unchanged += 1;
        onProgress({ stage: `${file.name} is already current`, completed, total: files.length, skipped });
        continue;
      }
      onProgress({ stage: `Downloading ${file.name}`, completed, total: files.length, skipped });
      const content = await client.readText(file.path);
      const revisionAfter = await client.currentRevision(file.path);
      if (revisionBefore && revisionAfter && revisionBefore !== revisionAfter) {
        // Being edited right this second — skip it and keep going instead of
        // abandoning every remaining file.
        failures.push(`${file.name} (being edited right now)`);
        continue;
      }
      await invoke("save_project_text_file", {
        dropboxPath: file.path,
        content,
        revisionId: revisionAfter || revisionBefore
      });
      completed += 1;
      onProgress({ stage: `Saved ${file.name}`, completed, total: files.length, skipped });
    } catch {
      failures.push(file.name);
    }
    // Gentle pause between files so a large project does not cluster Dropbox
    // calls and trip its rate limits. Downloads stay sequential and calm.
    await new Promise((resolve) => setTimeout(resolve, 200));
  }

  // Files that vanished from Dropbox (deleted or renamed) get tucked into
  // Backups locally instead of haunting the shelf and search forever.
  let retired = 0;
  const listed = new Set(everything.map((file) => file.path));
  // If the library could not be read this time, its files are unaccounted for
  // rather than gone, and retiring them would empty the codex shelf over a
  // moment's bad connection.
  for (const path of knownPaths) {
    if (listed.has(path) || path.startsWith("local:")) continue;
    if (!shared.read && isSharedFile(project.sharedRoot, path)) continue;
    try {
      await invoke("retire_project_file", { dropboxPath: path });
      retired += 1;
    } catch { /* leave it for next time */ }
  }

  const parts = [`${completed} saved`, `${unchanged} already current`];
  if (skipped) parts.push(`${skipped} left on Dropbox`);
  if (retired) parts.push(`${retired} removed on Dropbox (tucked into Backups)`);
  if (withheld) parts.push(`${withheld} not needed for your role`);
  if (failures.length) parts.push(`${failures.length} had problems: ${failures[0]}${failures.length > 1 ? "…" : ""}`);
  return { stage: `Update finished — ${parts.join(" · ")}.`, completed, total: files.length, skipped };
}

// The shared library, one level up. Deliberately NOT recursive: the folders
// beside the codices are the other projects, and The Long Rot must never start
// downloading Project Zero Author's book.
// `read` reports whether the library was actually reachable. The retiring step
// below needs that: a library that could not be listed is not a library whose
// files were deleted, and mistaking one for the other would sweep every codex
// into Backups.
async function collectSharedFiles(
  client: LongRotMcpClient,
  sharedRoot: string | undefined,
  onProgress: (progress: DownloadProgress) => void
): Promise<{ files: ProjectEntry[]; read: boolean }> {
  if (!sharedRoot) return { files: [], read: true };
  onProgress({ stage: "Checking the shared codex", completed: 0, total: 0, skipped: 0 });
  try {
    const entries = await client.listFolder(sharedRoot);
    return { files: entries.filter((entry) => entry.type === "file"), read: true };
  } catch {
    // The project's own files matter more than the codices — a shared library
    // that cannot be read must never fail the whole download.
    return { files: [], read: false };
  }
}

async function collectFiles(
  client: LongRotMcpClient,
  path: string,
  onProgress: (progress: DownloadProgress) => void
): Promise<ProjectEntry[]> {
  onProgress({ stage: `Checking ${path}`, completed: 0, total: 0, skipped: 0 });
  const entries = await client.listFolder(path);
  const files = entries.filter((entry) => entry.type === "file");
  // ".mcg" holds the app's own shared settings, not project writing.
  const folders = entries.filter((entry) => entry.type === "folder" && entry.name !== ".mcg");
  for (const folder of folders) {
    files.push(...await collectFiles(client, folder.path, onProgress));
  }
  return files;
}

export function formatWorkspaceTime(value: string | null): string {
  if (!value) return "Never";
  const seconds = Number(value);
  return Number.isFinite(seconds) ? new Date(seconds * 1000).toLocaleString() : value;
}
