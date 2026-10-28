use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    env, fs,
    path::{Component, Path, PathBuf},
    process::Command,
    sync::Mutex,
};

// Which project this app is working on. MaggotClaw Games is the program; a
// project is one of the things worked on inside it, so the name and remote
// folder are set by the app rather than baked in here.
/// (project name, its Dropbox root, its shared library if it has one)
static ACTIVE_PROJECT: Mutex<Option<(String, String, Option<String>)>> = Mutex::new(None);

// Only a first-run fallback: the app names its project the moment any window
// opens. Kept so an existing workspace is never orphaned.
const DEFAULT_PROJECT_NAME: &str = "The Long Rot";
const DEFAULT_DROPBOX_ROOT: &str = "/MaggotClaw Games/The Long Rot";
const DEFAULT_SHARED_ROOT: &str = "/MaggotClaw Games";

fn project_name() -> String {
    ACTIVE_PROJECT
        .lock()
        .ok()
        .and_then(|guard| guard.as_ref().map(|(name, _, _)| name.clone()))
        .unwrap_or_else(|| DEFAULT_PROJECT_NAME.to_string())
}

fn dropbox_root() -> String {
    ACTIVE_PROJECT
        .lock()
        .ok()
        .and_then(|guard| guard.as_ref().map(|(_, root, _)| root.clone()))
        .unwrap_or_else(|| DEFAULT_DROPBOX_ROOT.to_string())
}

/// None unless the app has declared one. A project without a shared library
/// must never be handed a folder it did not ask for.
fn shared_root() -> Option<String> {
    ACTIVE_PROJECT
        .lock()
        .ok()
        .and_then(|guard| guard.as_ref().and_then(|(_, _, shared)| shared.clone()))
        .or_else(|| {
            // First run, before any window has named the project: fall back to
            // the built-in default's own library so a fresh workspace still
            // files codices correctly.
            ACTIVE_PROJECT
                .lock()
                .ok()
                .filter(|guard| guard.is_none())
                .map(|_| DEFAULT_SHARED_ROOT.to_string())
        })
}

/// The app names the project it is working on; every local folder and path
/// check follows it from here.
#[tauri::command]
pub fn set_active_project(
    name: String,
    dropbox_root: String,
    shared_root: Option<String>,
) -> Result<(), String> {
    let clean_name = name.trim().to_string();
    if clean_name.is_empty() || clean_name.contains(['\\', '/', ':', '*', '?', '"', '<', '>', '|']) {
        return Err("That project name cannot be used as a folder name.".to_string());
    }
    let clean_root = dropbox_root.trim().trim_end_matches('/').to_string();
    if !clean_root.starts_with('/') || clean_root.contains("..") {
        return Err("That project folder is not a valid location.".to_string());
    }
    // A shared library is optional, but a bad one is refused outright rather
    // than silently ignored — quietly dropping it would leave the app thinking
    // codices were reachable when they were not.
    let clean_shared = match shared_root.map(|value| value.trim().trim_end_matches('/').to_string()) {
        Some(value) if value.is_empty() => None,
        Some(value) => {
            if !value.starts_with('/') || value.contains("..") {
                return Err("That shared codex folder is not a valid location.".to_string());
            }
            // The project must sit inside its own library, or the two are
            // unrelated folders and "shared" means nothing.
            if !clean_root.starts_with(&format!("{value}/")) {
                return Err("That shared codex folder does not contain this project.".to_string());
            }
            Some(value)
        }
        None => None,
    };
    let mut guard = ACTIVE_PROJECT
        .lock()
        .map_err(|_| "The project could not be switched just now.".to_string())?;
    *guard = Some((clean_name, clean_root, clean_shared));
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceFile {
    dropbox_path: String,
    local_relative_path: String,
    revision_id: Option<String>,
    content_hash: String,
    downloaded_at: String,
    byte_count: usize,
    status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceManifest {
    project_name: String,
    dropbox_root: String,
    workspace_path: String,
    created_at: String,
    last_download_at: Option<String>,
    upload_enabled: bool,
    files: Vec<WorkspaceFile>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceStatus {
    workspace_path: String,
    initialized: bool,
    downloaded_files: usize,
    pending_binary_files: usize,
    last_download_at: Option<String>,
    upload_enabled: bool,
}

fn timestamp() -> String {
    // UTC is enough for durable ordering and avoids adding a time dependency.
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|value| value.as_secs().to_string())
        .unwrap_or_else(|_| "0".to_string())
}

fn workspace_root() -> Result<PathBuf, String> {
    let profile = env::var_os("USERPROFILE")
        .map(PathBuf::from)
        .ok_or_else(|| "Windows could not locate your user folder.".to_string())?;
    Ok(profile
        .join("Documents")
        .join("MaggotClaw Games")
        .join(project_name()))
}

fn manifest_path(root: &Path) -> PathBuf {
    root.join(".mcg-project").join("manifest.json")
}

fn empty_manifest(root: &Path) -> WorkspaceManifest {
    WorkspaceManifest {
        project_name: project_name(),
        dropbox_root: dropbox_root(),
        workspace_path: root.display().to_string(),
        created_at: timestamp(),
        last_download_at: None,
        upload_enabled: false,
        files: Vec::new(),
    }
}

fn load_manifest(root: &Path) -> Result<WorkspaceManifest, String> {
    let path = manifest_path(root);
    if !path.exists() {
        return Ok(empty_manifest(root));
    }
    let text = fs::read_to_string(path)
        .map_err(|_| "The local project inventory could not be read.".to_string())?;
    serde_json::from_str(&text)
        .map_err(|_| "The local project inventory is damaged and was not changed.".to_string())
}

fn save_manifest(root: &Path, manifest: &WorkspaceManifest) -> Result<(), String> {
    let path = manifest_path(root);
    let temporary = path.with_extension("json.tmp");
    let contents = serde_json::to_vec_pretty(manifest)
        .map_err(|_| "The local project inventory could not be prepared.".to_string())?;
    fs::write(&temporary, contents)
        .map_err(|_| "The local project inventory could not be saved.".to_string())?;
    // fs::rename on Windows replaces an existing destination atomically, so the
    // old inventory exists right up until the new one takes its place.
    fs::rename(&temporary, &path)
        .map_err(|_| "The local project inventory could not be finalized.".to_string())
}

fn initialize() -> Result<PathBuf, String> {
    let root = workspace_root()?;
    for folder in [
        "01 Originals",
        "02 Working Files",
        "03 AI Context",
        "04 Proposed Changes",
        "05 Approved Uploads",
        "06 Exports",
        "07 Backups",
        ".mcg-project",
    ] {
        fs::create_dir_all(root.join(folder))
            .map_err(|_| format!("Windows could not create the local {folder} folder."))?;
    }
    let path = manifest_path(&root);
    if !path.exists() {
        save_manifest(&root, &empty_manifest(&root))?;
    }
    Ok(root)
}

/// Where shared-library files are filed locally. Mirrors SHARED_FOLDER in
/// src/projects.ts — a codex must never look like it came out of the
/// project's own folder.
const SHARED_FOLDER: &str = "(Shared Codex)";

/// The shared library is the folder holding the codices every project draws
/// on. Only files sitting directly in it qualify — its sub-folders are the
/// other projects, and pulling those in would mean one book downloading
/// another.
///
/// The library is declared by the app, never inferred from the project root.
/// Inferring it would quietly grant every project a shared folder it never
/// asked for: a project rooted at "/Photos/Wedding" would start accepting
/// anything sitting in "/Photos".
fn shared_relative_path(normalized: &str) -> Option<PathBuf> {
    let shared = shared_root()?;
    let parent = shared.trim_end_matches('/');
    if parent.is_empty() {
        return None;
    }
    let rest = normalized.strip_prefix(&format!("{parent}/"))?;
    // A slash left in `rest` means the file is inside a sub-folder, not the
    // shared library itself. "." and ".." are rejected outright: Path::components
    // quietly drops a lone ".", so the traversal guard downstream would not see
    // it and the folder itself would be filed as though it were a codex.
    if rest.is_empty() || rest.contains('/') || rest == "." || rest == ".." {
        return None;
    }
    Some(PathBuf::from(SHARED_FOLDER).join(rest))
}

fn safe_relative_path(dropbox_path: &str) -> Result<PathBuf, String> {
    let normalized = dropbox_path.replace('\\', "/");
    let prefix = format!("{}/", dropbox_root());
    let owned;
    // "local:<path>" is a file brought in from the book folder on this
    // computer (sync_local_book); the path after it is already relative.
    let relative = match normalized
        .strip_prefix("local:")
        .or_else(|| normalized.strip_prefix(prefix.as_str()))
    {
        Some(inside) => inside,
        None => {
            let shared = shared_relative_path(&normalized)
                .ok_or_else(|| "That file is outside this project.".to_string())?;
            // Already namespaced and checked for separators above; the
            // traversal guard below still applies to the file name itself.
            owned = shared.to_string_lossy().replace('\\', "/");
            owned.as_str()
        }
    };
    let path = Path::new(relative);
    if path.as_os_str().is_empty()
        || path
            .components()
            .any(|part| !matches!(part, Component::Normal(_)))
    {
        return Err("That project file path is unsafe.".to_string());
    }
    Ok(path.to_path_buf())
}

fn write_copy(path: &Path, content: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|_| "A local project folder could not be created.".to_string())?;
    }
    let temporary = path.with_extension(format!(
        "{}.tmp",
        path.extension()
            .and_then(|value| value.to_str())
            .unwrap_or("file")
    ));
    fs::write(&temporary, content)
        .map_err(|_| "A local project file could not be saved.".to_string())?;
    fs::rename(temporary, path)
        .map_err(|_| "A local project file could not be finalized.".to_string())
}

#[tauri::command]
pub fn initialize_project_workspace() -> Result<WorkspaceStatus, String> {
    let root = initialize()?;
    project_workspace_status_from(&root)
}

#[tauri::command]
pub fn project_workspace_status() -> Result<WorkspaceStatus, String> {
    let root = workspace_root()?;
    if !manifest_path(&root).exists() {
        return Ok(WorkspaceStatus {
            workspace_path: root.display().to_string(),
            initialized: false,
            downloaded_files: 0,
            pending_binary_files: 0,
            last_download_at: None,
            upload_enabled: false,
        });
    }
    project_workspace_status_from(&root)
}

fn project_workspace_status_from(root: &Path) -> Result<WorkspaceStatus, String> {
    let manifest = load_manifest(root)?;
    Ok(WorkspaceStatus {
        workspace_path: root.display().to_string(),
        initialized: true,
        downloaded_files: manifest
            .files
            .iter()
            .filter(|item| item.status == "downloaded")
            .count(),
        pending_binary_files: manifest
            .files
            .iter()
            .filter(|item| item.status == "needs-binary-download")
            .count(),
        last_download_at: manifest.last_download_at,
        upload_enabled: false,
    })
}

#[tauri::command]
pub fn save_project_text_file(
    dropbox_path: String,
    content: String,
    revision_id: Option<String>,
) -> Result<WorkspaceFile, String> {
    let root = initialize()?;
    let relative = safe_relative_path(&dropbox_path)?;
    let original = root.join("01 Originals").join(&relative);
    // Appending ".md" (instead of swapping the extension) keeps "Notes.txt"
    // and "Notes.json" from colliding into one AI Context file.
    let ai_relative = PathBuf::from(format!("{}.md", relative.display()));
    let ai_copy = root.join("03 AI Context").join(&ai_relative);
    let mut hasher = Sha256::new();
    hasher.update(content.as_bytes());
    let content_hash = format!("{:x}", hasher.finalize());
    let mut manifest = load_manifest(&root)?;

    if original.exists() {
        let old = fs::read(&original)
            .map_err(|_| "The existing local original could not be backed up.".to_string())?;
        let mut old_hasher = Sha256::new();
        old_hasher.update(&old);
        let old_hash = format!("{:x}", old_hasher.finalize());
        if old_hash != content_hash {
            let backup = root
                .join("07 Backups")
                .join(timestamp())
                .join("01 Originals")
                .join(&relative);
            write_copy(&backup, &old)?;
        }
    }

    write_copy(&original, content.as_bytes())?;
    let heading = relative
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or("Project file");
    let ai_content = format!(
        "# {heading}\n\n<!-- Source: {dropbox_path} | Revision: {} | Hash: {content_hash} -->\n\n{content}",
        revision_id.as_deref().unwrap_or("not supplied")
    );
    write_copy(&ai_copy, ai_content.as_bytes())?;

    let record = WorkspaceFile {
        dropbox_path: dropbox_path.clone(),
        local_relative_path: relative.display().to_string(),
        revision_id,
        content_hash,
        downloaded_at: timestamp(),
        byte_count: content.len(),
        status: "downloaded".to_string(),
    };
    manifest
        .files
        .retain(|item| item.dropbox_path != dropbox_path);
    manifest.files.push(record.clone());
    manifest
        .files
        .sort_by(|left, right| left.dropbox_path.cmp(&right.dropbox_path));
    manifest.last_download_at = Some(timestamp());
    manifest.upload_enabled = false;
    save_manifest(&root, &manifest)?;
    Ok(record)
}

/// Downloads a Word document (or any other non-text project file) straight from
/// Dropbox into "01 Originals". The bytes never travel through the front end,
/// so a large chapter costs one download instead of a download plus a bloated
/// JSON round trip.
///
/// There is no "03 AI Context" copy here: a .docx is a zip, not readable prose.
/// The front end extracts the words afterwards and calls
/// `save_project_ai_context`, which is what keeps Word chapters usable by Claude.
#[tauri::command]
pub async fn download_project_binary_file(
    creds: crate::dropbox::DropboxCreds,
    dropbox_path: String,
    revision_id: Option<String>,
) -> Result<WorkspaceFile, String> {
    let root = initialize()?;
    let relative = safe_relative_path(&dropbox_path)?;
    let original = root.join("01 Originals").join(&relative);
    let content = crate::dropbox::download_bytes(&creds, &dropbox_path).await?;
    let mut hasher = Sha256::new();
    hasher.update(&content);
    let content_hash = format!("{:x}", hasher.finalize());
    let mut manifest = load_manifest(&root)?;

    // Same courtesy the text path gives: the previous copy is kept before the
    // new one lands, so a bad overwrite is always recoverable locally.
    if original.exists() {
        let old = fs::read(&original)
            .map_err(|_| "The existing local original could not be backed up.".to_string())?;
        let mut old_hasher = Sha256::new();
        old_hasher.update(&old);
        if format!("{:x}", old_hasher.finalize()) != content_hash {
            let backup = root
                .join("07 Backups")
                .join(timestamp())
                .join("01 Originals")
                .join(&relative);
            write_copy(&backup, &old)?;
        }
    }

    write_copy(&original, &content)?;

    let record = WorkspaceFile {
        dropbox_path: dropbox_path.clone(),
        local_relative_path: relative.display().to_string(),
        revision_id,
        content_hash,
        downloaded_at: timestamp(),
        byte_count: content.len(),
        status: "downloaded".to_string(),
    };
    manifest
        .files
        .retain(|item| item.dropbox_path != dropbox_path);
    manifest.files.push(record.clone());
    manifest
        .files
        .sort_by(|left, right| left.dropbox_path.cmp(&right.dropbox_path));
    manifest.last_download_at = Some(timestamp());
    manifest.upload_enabled = false;
    save_manifest(&root, &manifest)?;
    Ok(record)
}

/// Writes the "03 AI Context" copy for a file whose readable text had to be
/// extracted elsewhere (Word documents). Text files get theirs written during
/// `save_project_text_file`; this is the same job for the binary path.
#[tauri::command]
pub fn save_project_ai_context(dropbox_path: String, content: String) -> Result<(), String> {
    let root = initialize()?;
    let relative = safe_relative_path(&dropbox_path)?;
    let ai_relative = PathBuf::from(format!("{}.md", relative.display()));
    let ai_copy = root.join("03 AI Context").join(&ai_relative);
    let heading = relative
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or("Project file");
    let ai_content =
        format!("# {heading}\n\n<!-- Source: {dropbox_path} | Extracted from a Word document -->\n\n{content}");
    write_copy(&ai_copy, ai_content.as_bytes())
}

#[tauri::command]
pub fn record_project_binary_file(dropbox_path: String) -> Result<WorkspaceFile, String> {
    let root = initialize()?;
    let relative = safe_relative_path(&dropbox_path)?;
    let mut manifest = load_manifest(&root)?;
    let record = WorkspaceFile {
        dropbox_path: dropbox_path.clone(),
        local_relative_path: relative.display().to_string(),
        revision_id: None,
        content_hash: String::new(),
        downloaded_at: timestamp(),
        byte_count: 0,
        status: "needs-binary-download".to_string(),
    };
    manifest
        .files
        .retain(|item| item.dropbox_path != dropbox_path);
    manifest.files.push(record.clone());
    manifest
        .files
        .sort_by(|left, right| left.dropbox_path.cmp(&right.dropbox_path));
    manifest.upload_enabled = false;
    save_manifest(&root, &manifest)?;
    Ok(record)
}

/// A file that vanished from Dropbox (deleted or renamed): its local original
/// and AI copies move into Backups/Removed — never destroyed — and it leaves
/// the inventory so the shelf, search, and AI context stop serving stale text.
#[tauri::command]
pub fn retire_project_file(dropbox_path: String) -> Result<(), String> {
    let root = initialize()?;
    let relative = safe_relative_path(&dropbox_path)?;
    let shelter = root
        .join("07 Backups")
        .join("Removed")
        .join(timestamp());
    let moves = [
        (root.join("01 Originals").join(&relative), shelter.join("01 Originals").join(&relative)),
        // Both AI-copy namings that have existed: "<file>.md" appended and the
        // older extension-swapped form.
        (
            root.join("03 AI Context").join(PathBuf::from(format!("{}.md", relative.display()))),
            shelter.join("03 AI Context").join(PathBuf::from(format!("{}.md", relative.display()))),
        ),
        (
            root.join("03 AI Context").join(relative.with_extension("md")),
            shelter.join("03 AI Context").join(relative.with_extension("md")),
        ),
    ];
    for (from, to) in moves {
        if !from.exists() {
            continue;
        }
        if let Some(parent) = to.parent() {
            fs::create_dir_all(parent)
                .map_err(|_| "The Backups shelter folder could not be created.".to_string())?;
        }
        fs::rename(&from, &to)
            .map_err(|_| "A removed file could not be tucked into Backups.".to_string())?;
    }
    let mut manifest = load_manifest(&root)?;
    manifest
        .files
        .retain(|item| item.dropbox_path != dropbox_path);
    save_manifest(&root, &manifest)
}

// ---- The book folder on this computer -------------------------------------
// Dropbox has been empty since 2026-08-26, so the master copy of the book is a
// folder on the desktop. "Update From Book Folder" copies everything new or
// changed from it into the workspace, the same way a Dropbox download would:
// originals into "01 Originals" (the old copy kept in "07 Backups" first), a
// readable copy into "03 AI Context", one inventory line each, recorded as
// "local:<path>". The book folder itself is only ever read.

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalBookSync {
    folder: String,
    added: usize,
    updated: usize,
    unchanged: usize,
    removed: usize,
    left_out: Vec<String>,
    /// "local:" paths of Word documents whose AI copy the front end writes.
    word_documents: Vec<String>,
}

const LOCAL_BOOK_TEXT: [&str; 3] = ["txt", "md", "json"];
const LOCAL_BOOK_DOCUMENTS: [&str; 2] = ["docx", "pdf"];
const LOCAL_BOOK_IMAGES: [&str; 4] = ["png", "jpg", "jpeg", "webp"];

pub(crate) fn book_folder_path(folder: &str) -> Result<PathBuf, String> {
    let given = PathBuf::from(folder.trim());
    if given.as_os_str().is_empty() {
        return Err("No book folder is set.".to_string());
    }
    if given.is_absolute() {
        return Ok(given);
    }
    let profile = env::var_os("USERPROFILE")
        .map(PathBuf::from)
        .ok_or_else(|| "Windows could not locate your user folder.".to_string())?;
    Ok(profile.join(given))
}

fn collect_book_files(base: &Path, dir: &Path, out: &mut Vec<(String, PathBuf)>) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        // Hidden tool folders (.mcg, .kilo, .vscode) and Windows' folder
        // settings are not part of the book.
        if name.starts_with('.') || name.eq_ignore_ascii_case("desktop.ini") {
            continue;
        }
        if path.is_dir() {
            collect_book_files(base, &path, out);
        } else if let Ok(rel) = path.strip_prefix(base) {
            out.push((rel.to_string_lossy().replace('\\', "/"), path.clone()));
        }
    }
}

/// A Reader Copy saved before any prose exists holds only its title block
/// ("THE LONG ROT / Chapter 05 - The Lead-In / Version 1.1"). Bringing it in
/// would make it the chapter's newest Reader Copy and hide the real text, so
/// it is left out and listed.
pub fn is_title_only_placeholder(text: &str) -> bool {
    let lines: Vec<&str> = text
        .lines()
        .map(|line| line.trim())
        .filter(|line| !line.is_empty() && !line.chars().all(|c| matches!(c, '═' | '=' | '_' | '-' | '—')))
        .collect();
    if lines.is_empty() || lines.len() > 5 {
        return lines.is_empty();
    }
    lines.iter().all(|line| {
        let upper = line.to_uppercase();
        let chars: Vec<char> = line.chars().collect();
        let file_title = chars.len() > 4
            && chars[0] == 'C'
            && chars[1].is_ascii_digit()
            && chars[2].is_ascii_digit()
            && chars[3] == '-';
        upper == "THE LONG ROT" || upper.starts_with("CHAPTER ") || upper.starts_with("VERSION ") || file_title
    })
}

#[tauri::command]
pub fn sync_local_book(folder: String) -> Result<LocalBookSync, String> {
    let book = book_folder_path(&folder)?;
    if !book.is_dir() {
        return Err(format!("The book folder was not found: {}", book.display()));
    }
    let root = initialize()?;
    let mut manifest = load_manifest(&root)?;
    let mut files = Vec::new();
    collect_book_files(&book, &book, &mut files);
    files.sort();

    let mut report = LocalBookSync {
        folder: book.display().to_string(),
        added: 0,
        updated: 0,
        unchanged: 0,
        removed: 0,
        left_out: Vec::new(),
        word_documents: Vec::new(),
    };
    let mut seen = std::collections::HashSet::new();
    let stamp = timestamp();

    for (rel, path) in files {
        let extension = Path::new(&rel)
            .extension()
            .and_then(|value| value.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let is_text = LOCAL_BOOK_TEXT.contains(&extension.as_str());
        let is_document = LOCAL_BOOK_DOCUMENTS.contains(&extension.as_str());
        let is_image = LOCAL_BOOK_IMAGES.contains(&extension.as_str());
        if !(is_text || is_document || is_image) {
            continue;
        }
        let bytes = fs::read(&path).map_err(|_| format!("{rel} could not be read from the book folder."))?;
        if bytes.is_empty() {
            report.left_out.push(format!("{rel} (empty)"));
            continue;
        }
        if extension == "txt" && bytes.len() < 1024 && is_title_only_placeholder(&String::from_utf8_lossy(&bytes)) {
            report.left_out.push(format!("{rel} (title only, no text yet)"));
            continue;
        }
        let key = format!("local:{rel}");
        let relative = safe_relative_path(&key)?;
        seen.insert(key.clone());
        let mut hasher = Sha256::new();
        hasher.update(&bytes);
        let content_hash = format!("{:x}", hasher.finalize());
        let original = root.join("01 Originals").join(&relative);
        let existing = manifest.files.iter().find(|item| item.dropbox_path == key).cloned();
        if let Some(item) = &existing {
            if item.content_hash == content_hash && original.exists() {
                report.unchanged += 1;
                continue;
            }
        }
        if original.exists() {
            let old = fs::read(&original)
                .map_err(|_| "The existing local original could not be backed up.".to_string())?;
            let mut old_hasher = Sha256::new();
            old_hasher.update(&old);
            if format!("{:x}", old_hasher.finalize()) != content_hash {
                let backup = root.join("07 Backups").join(&stamp).join("01 Originals").join(&relative);
                write_copy(&backup, &old)?;
            }
        }
        write_copy(&original, &bytes)?;
        if extension == "txt" || extension == "md" {
            let heading = relative.file_stem().and_then(|value| value.to_str()).unwrap_or("Project file");
            let ai_copy = root.join("03 AI Context").join(PathBuf::from(format!("{}.md", relative.display())));
            let ai_content = format!(
                "# {heading}\n\n<!-- Source: {key} | Hash: {content_hash} -->\n\n{}",
                String::from_utf8_lossy(&bytes)
            );
            write_copy(&ai_copy, ai_content.as_bytes())?;
        }
        if extension == "docx" {
            report.word_documents.push(key.clone());
        }
        let record = WorkspaceFile {
            dropbox_path: key.clone(),
            local_relative_path: relative.display().to_string(),
            revision_id: Some(format!("local-{stamp}")),
            content_hash,
            downloaded_at: stamp.clone(),
            byte_count: bytes.len(),
            // Pictures are kept with the book but are not chapters or codex
            // files, so the shelf, search and explorer leave them alone.
            status: if is_image { "image".to_string() } else { "downloaded".to_string() },
        };
        manifest.files.retain(|item| item.dropbox_path != key);
        manifest.files.push(record);
        if existing.is_some() {
            report.updated += 1;
        } else {
            report.added += 1;
        }
    }

    let gone: Vec<String> = manifest
        .files
        .iter()
        .filter(|item| item.dropbox_path.starts_with("local:") && !seen.contains(&item.dropbox_path))
        .map(|item| item.dropbox_path.clone())
        .collect();
    manifest.files.sort_by(|left, right| left.dropbox_path.cmp(&right.dropbox_path));
    manifest.last_download_at = Some(stamp);
    manifest.upload_enabled = false;
    save_manifest(&root, &manifest)?;
    // Files no longer in the book folder: tucked into Backups/Removed, never deleted.
    for path in gone {
        retire_project_file(path)?;
        report.removed += 1;
    }
    Ok(report)
}

#[cfg(test)]
mod local_book_tests {
    use super::is_title_only_placeholder;

    #[test]
    fn title_block_is_a_placeholder() {
        let text = "\n═════\nTHE LONG ROT\n\nChapter 05 - The Lead-In\nVersion 1.1\n═════\n";
        assert!(is_title_only_placeholder(text));
    }

    #[test]
    fn prose_is_not_a_placeholder() {
        let text = "THE LONG ROT\nChapter 01\n\nBlack water keeps nothing.";
        assert!(!is_title_only_placeholder(text));
    }
}

/// A dictated idea, dated and dropped into 02 Working Files/Ideas — explicitly
/// non-canon until the author promotes it.
#[tauri::command]
pub fn save_idea_note(content: String) -> Result<String, String> {
    let trimmed = content.trim();
    if trimmed.is_empty() {
        return Err("Say or type the idea first.".to_string());
    }
    let root = initialize()?;
    let folder = root.join("02 Working Files").join("Ideas");
    fs::create_dir_all(&folder)
        .map_err(|_| "The Ideas folder could not be created.".to_string())?;
    let stamp = timestamp();
    let name = format!("Idea {stamp}.md");
    let body = format!("# Idea\n\n{trimmed}\n");
    write_copy(&folder.join(&name), body.as_bytes())?;
    Ok(format!("02 Working Files/Ideas/{name}"))
}

/// The settings backup file, kept in Documents beside the projects folder.
fn settings_backup_path() -> Result<PathBuf, String> {
    let profile = env::var_os("USERPROFILE")
        .map(PathBuf::from)
        .ok_or_else(|| "Windows could not locate your user folder.".to_string())?;
    Ok(profile
        .join("Documents")
        .join("MaggotClaw Games Settings Backup.json"))
}

/// Writes every setting worth keeping to one file, so a new install — or a new
/// computer — can pick them all back up.
#[tauri::command]
pub fn export_settings(contents: String) -> Result<String, String> {
    let path = settings_backup_path()?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|_| "The Documents folder could not be opened.".to_string())?;
    }
    fs::write(&path, contents.as_bytes())
        .map_err(|_| "The settings file could not be saved.".to_string())?;
    Ok(path.display().to_string())
}

#[tauri::command]
pub fn import_settings() -> Result<String, String> {
    let path = settings_backup_path()?;
    fs::read_to_string(&path).map_err(|_| {
        format!(
            "No settings file was found at {}.",
            path.display()
        )
    })
}

/// Writes a file anywhere inside the local workspace. Used by the app and by
/// Claude's requests; the path is checked so nothing can be written outside
/// the project folder.
#[tauri::command]
pub fn write_workspace_file(local_relative_path: String, content: String) -> Result<(), String> {
    let root = initialize()?;
    let relative = checked_relative(&local_relative_path)?;
    write_copy(&root.join(relative), content.as_bytes())
}

/// Moves a file within the workspace, keeping a backup of anything it would
/// replace. Nothing is ever destroyed.
#[tauri::command]
pub fn move_workspace_file(from_relative: String, to_relative: String) -> Result<(), String> {
    let root = initialize()?;
    let from = root.join(checked_relative(&from_relative)?);
    let to = root.join(checked_relative(&to_relative)?);
    if !from.exists() {
        return Err("That file is not in the local workspace.".to_string());
    }
    if to.exists() {
        let existing =
            fs::read(&to).map_err(|_| "The file already there could not be backed up.".to_string())?;
        let backup = root
            .join("07 Backups")
            .join("Replaced")
            .join(timestamp())
            .join(checked_relative(&to_relative)?);
        write_copy(&backup, &existing)?;
    }
    if let Some(parent) = to.parent() {
        fs::create_dir_all(parent)
            .map_err(|_| "The destination folder could not be created.".to_string())?;
    }
    fs::rename(&from, &to).map_err(|_| "That file could not be moved.".to_string())
}

#[tauri::command]
pub fn open_project_workspace() -> Result<(), String> {
    let root = initialize()?;
    Command::new("explorer.exe")
        .arg(root)
        .spawn()
        .map(|_| ())
        .map_err(|_| "Windows could not open the local project folder.".to_string())
}

// ----- Project Explorer: read-only views over the downloaded local files -----

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectDocument {
    dropbox_path: String,
    local_relative_path: String,
    revision_id: Option<String>,
    byte_count: usize,
    status: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    local_relative_path: String,
    match_count: usize,
    snippet: String,
}

/// Every file the workspace knows about (downloaded text and pending binaries).
#[tauri::command]
pub fn list_project_documents() -> Result<Vec<ProjectDocument>, String> {
    let root = workspace_root()?;
    if !manifest_path(&root).exists() {
        return Ok(Vec::new());
    }
    let manifest = load_manifest(&root)?;
    Ok(manifest
        .files
        .into_iter()
        .map(|file| ProjectDocument {
            dropbox_path: file.dropbox_path,
            local_relative_path: file.local_relative_path,
            revision_id: file.revision_id,
            byte_count: file.byte_count,
            status: file.status,
        })
        .collect())
}

fn checked_relative(local_relative_path: &str) -> Result<PathBuf, String> {
    let relative = Path::new(local_relative_path);
    if relative.as_os_str().is_empty()
        || relative
            .components()
            .any(|part| !matches!(part, Component::Normal(_)))
    {
        return Err("That project file path is unsafe.".to_string());
    }
    Ok(relative.to_path_buf())
}

/// Raw bytes of one workspace file — used for Word documents, which the
/// frontend renders itself. Read-only, path-checked, originals only.
#[tauri::command]
pub fn read_project_document_bytes(local_relative_path: String) -> Result<Vec<u8>, String> {
    let root = workspace_root()?;
    let relative = checked_relative(&local_relative_path)?;
    let full = root.join("01 Originals").join(relative);
    fs::read(&full)
        .map_err(|_| "That project file could not be read from the local workspace.".to_string())
}

// ----- Page-exact copies ----------------------------------------------------
//
// A chapter written in Word carries things no HTML renderer will reproduce:
// filled header blocks, text boxes, WordArt, 3D lettering. docx-preview draws
// none of them, so a styled chapter arrived stripped however the CSS was
// tuned. The only thing that renders a Word file exactly like Word is Word,
// so it makes the picture: the chapter goes out as a PDF beside the original
// and readers see the page the author actually built.

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// The page-exact companion to a chapter: same folder, same name, .pdf.
fn pdf_beside(path: &Path) -> PathBuf {
    path.with_extension("pdf")
}

/// Hands a Word document to Word itself and asks for a PDF back.
///
/// Word is driven invisibly and never told to quit while the author still has
/// documents of his own open — a bare Quit() closes the whole session, unsaved
/// chapters with it. We close only the document we opened.
#[tauri::command]
pub fn convert_document_to_pdf(local_relative_path: String) -> Result<String, String> {
    let root = workspace_root()?;
    let relative = checked_relative(&local_relative_path)?;
    let source = root.join("01 Originals").join(&relative);
    if !source.is_file() {
        return Err("That chapter is not in the local workspace yet.".to_string());
    }
    let target = pdf_beside(&source);

    let script = r#"
$ErrorActionPreference = 'Stop'
$src = $env:MCG_PDF_SOURCE
$out = $env:MCG_PDF_TARGET
try { $word = New-Object -ComObject Word.Application } catch {
  Write-Output 'NOWORD'; exit 0
}
$word.Visible = $false
$word.DisplayAlerts = 0
$doc = $null
try {
  $doc = $word.Documents.Open($src, [ref]$false, [ref]$true)
  $doc.SaveAs2($out, 17)
  Write-Output 'OK'
} catch {
  Write-Output ('FAIL:' + $_.Exception.Message)
} finally {
  if ($doc -ne $null) { try { $doc.Close([ref]$false) } catch {} }
  # Only shut Word down if it has nothing of the author's left open.
  try { if ($word.Documents.Count -eq 0) { $word.Quit() } } catch {}
}
"#;

    let mut command = Command::new("powershell");
    command
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .env("MCG_PDF_SOURCE", &source)
        .env("MCG_PDF_TARGET", &target)
        .stdin(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let output = command
        .output()
        .map_err(|_| "Windows could not start Word to make the page-exact copy.".to_string())?;
    let said = String::from_utf8_lossy(&output.stdout);
    if said.contains("NOWORD") {
        return Err(
            "Microsoft Word is not installed on this computer, so the page-exact copy could not \
             be made. Nothing was changed."
                .to_string(),
        );
    }
    if !said.contains("OK") {
        let detail = said
            .lines()
            .find_map(|line| line.strip_prefix("FAIL:"))
            .unwrap_or("Word could not save it.")
            .trim()
            .to_string();
        return Err(format!(
            "Word could not make the page-exact copy: {detail} Nothing was changed."
        ));
    }
    if !target.is_file() {
        return Err("Word reported success but no page-exact copy appeared.".to_string());
    }
    // The full path, because the next step hands this straight to the
    // uploader. The reader works out its own relative path from the chapter.
    Ok(target.to_string_lossy().to_string())
}

/// Word documents sitting in 01 Originals (dropped in by hand or synced later).
/// They never appear in the text manifest, so the shelf asks for them here.
#[tauri::command]
pub fn list_workspace_docx() -> Result<Vec<String>, String> {
    let root = workspace_root()?.join("01 Originals");
    let mut found = Vec::new();
    let mut stack = vec![root.clone()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else { continue };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                stack.push(path);
            } else if path
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| e.eq_ignore_ascii_case("docx"))
            {
                if let Ok(relative) = path.strip_prefix(&root) {
                    found.push(relative.to_string_lossy().replace('\\', "/"));
                }
            }
        }
    }
    found.sort();
    Ok(found)
}

/// Text files waiting in 05 Approved Uploads. Only what the owner placed there.
#[tauri::command]
pub fn list_approved_uploads() -> Result<Vec<String>, String> {
    let root = workspace_root()?.join("05 Approved Uploads");
    let mut found = Vec::new();
    let mut stack = vec![root.clone()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else { continue };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                stack.push(path);
            } else if let Ok(relative) = path.strip_prefix(&root) {
                found.push(relative.to_string_lossy().replace('\\', "/"));
            }
        }
    }
    found.sort();
    Ok(found)
}

#[tauri::command]
pub fn read_approved_upload(local_relative_path: String) -> Result<String, String> {
    let root = workspace_root()?;
    let relative = checked_relative(&local_relative_path)?;
    let full = root.join("05 Approved Uploads").join(relative);
    fs::read_to_string(&full)
        .map_err(|_| "That approved file could not be read as text. Word and other binary files cannot be uploaded yet.".to_string())
}

/// After a successful upload the file moves to 06 Exports/Uploaded so the
/// approved folder only ever holds work still waiting to go.
#[tauri::command]
pub fn archive_approved_upload(local_relative_path: String) -> Result<(), String> {
    let root = workspace_root()?;
    let relative = checked_relative(&local_relative_path)?;
    let from = root.join("05 Approved Uploads").join(&relative);
    let to = root.join("06 Exports").join("Uploaded").join(&relative);
    if let Some(parent) = to.parent() {
        fs::create_dir_all(parent).map_err(|_| "The uploaded-archive folder could not be created.".to_string())?;
    }
    fs::rename(&from, &to).map_err(|_| "The uploaded file could not be archived.".to_string())
}

/// The exact local original text of one downloaded file.
#[tauri::command]
pub fn read_project_document(local_relative_path: String) -> Result<String, String> {
    let root = workspace_root()?;
    let relative = checked_relative(&local_relative_path)?;
    let full = root.join("01 Originals").join(relative);
    fs::read_to_string(&full)
        .map_err(|_| "That project file could not be read from the local workspace.".to_string())
}

/// Case-insensitive content search across downloaded files. Returns each file
/// that mentions the query, how many times, and a one-line snippet. No AI used.
#[tauri::command]
pub fn search_project_documents(query: String) -> Result<Vec<SearchHit>, String> {
    let needle = query.trim().to_lowercase();
    if needle.is_empty() {
        return Ok(Vec::new());
    }
    let root = workspace_root()?;
    if !manifest_path(&root).exists() {
        return Ok(Vec::new());
    }
    let manifest = load_manifest(&root)?;
    let mut hits: Vec<SearchHit> = Vec::new();
    for file in manifest.files.iter().filter(|item| item.status == "downloaded") {
        let full = root.join("01 Originals").join(&file.local_relative_path);
        let content = match fs::read_to_string(&full) {
            Ok(value) => value,
            Err(_) => continue,
        };
        let lower = content.to_lowercase();
        let count = lower.matches(&needle).count();
        if count == 0 {
            continue;
        }
        let snippet = content
            .lines()
            .find(|line| line.to_lowercase().contains(&needle))
            .map(|line| {
                let trimmed = line.trim();
                if trimmed.chars().count() > 140 {
                    trimmed.chars().take(140).collect::<String>() + "…"
                } else {
                    trimmed.to_string()
                }
            })
            .unwrap_or_default();
        hits.push(SearchHit {
            local_relative_path: file.local_relative_path.clone(),
            match_count: count,
            snippet,
        });
    }
    hits.sort_by(|left, right| right.match_count.cmp(&left.match_count));
    Ok(hits)
}

#[cfg(test)]
mod tests {
    use super::{safe_relative_path, set_active_project};
    use std::sync::Mutex;

    // These tests all read and write one global active project, and Rust runs
    // tests in parallel by default. Without this they pass or fail depending
    // on the scheduler, which is worse than having no test at all.
    static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());

    #[test]
    fn accepts_only_paths_inside_the_project() {
        let _guard = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
        restore_default_project();
        assert_eq!(
            safe_relative_path("/MaggotClaw Games/The Long Rot/Stories/Chapter 1.txt")
                .unwrap()
                .to_string_lossy(),
            "Stories/Chapter 1.txt"
        );
        assert!(safe_relative_path("/Somewhere Else/file.txt").is_err());
        assert!(safe_relative_path("/MaggotClaw Games/The Long Rot/../secret.txt").is_err());
    }

    #[test]
    fn files_a_shared_codex_under_its_own_folder() {
        let _guard = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
        restore_default_project();
        assert_eq!(
            safe_relative_path("/MaggotClaw Games/01 Codex, ID Registry v1.31.txt")
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/"),
            "(Shared Codex)/01 Codex, ID Registry v1.31.txt"
        );
    }

    #[test]
    fn never_accepts_a_sibling_project_as_shared() {
        let _guard = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
        restore_default_project();
        // The Long Rot must not be able to file Project Zero Author's pages
        // just because the two sit side by side under the same parent.
        assert!(safe_relative_path("/MaggotClaw Games/Project Zero Author/Chapter 01.txt").is_err());
        assert!(safe_relative_path("/MaggotClaw Games/Operations/06 Templates/Template.txt").is_err());
    }

    #[test]
    fn shared_paths_still_refuse_traversal() {
        let _guard = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
        restore_default_project();
        assert!(safe_relative_path("/MaggotClaw Games/../secret.txt").is_err());
        assert!(safe_relative_path("/MaggotClaw Games/.").is_err());
    }

    #[test]
    fn the_shared_folder_itself_is_not_a_file() {
        let _guard = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
        restore_default_project();
        assert!(safe_relative_path("/MaggotClaw Games").is_err());
        assert!(safe_relative_path("/MaggotClaw Games/").is_err());
    }

    #[test]
    fn a_project_without_a_library_is_never_given_one() {
        let _guard = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
        restore_default_project();
        // The library must be declared by the app, not inferred from the
        // project's parent folder. Inferring it would mean a project rooted at
        // "/Photos/Wedding" quietly accepting anything sitting in "/Photos".
        set_active_project("Wedding".into(), "/Photos/Wedding".into(), None).unwrap();
        assert!(safe_relative_path("/Photos/loose-note.txt").is_err());
        assert_eq!(
            safe_relative_path("/Photos/Wedding/vows.txt")
                .unwrap()
                .to_string_lossy(),
            "vows.txt"
        );
        restore_default_project();
    }

    #[test]
    fn a_library_must_actually_contain_its_project() {
        let _guard = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
        restore_default_project();
        assert!(set_active_project("Odd".into(), "/A/Project".into(), Some("/B".into())).is_err());
        restore_default_project();
    }

    #[test]
    fn a_declared_library_is_honoured() {
        let _guard = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
        restore_default_project();
        set_active_project(
            "The Long Rot".into(),
            "/MaggotClaw Games/The Long Rot".into(),
            Some("/MaggotClaw Games".into()),
        )
        .unwrap();
        assert!(safe_relative_path("/MaggotClaw Games/00 Master Codex v2.7.txt").is_ok());
        assert!(safe_relative_path("/MaggotClaw Games/Project Zero Author/Ch1.txt").is_err());
        restore_default_project();
    }

    // The tests share one global project, so each one that changes it puts the
    // built-in default back for whichever runs next.
    fn restore_default_project() {
        set_active_project(
            super::DEFAULT_PROJECT_NAME.into(),
            super::DEFAULT_DROPBOX_ROOT.into(),
            Some(super::DEFAULT_SHARED_ROOT.into()),
        )
        .unwrap();
    }
}
