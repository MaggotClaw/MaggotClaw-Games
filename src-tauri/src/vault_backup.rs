// ---- Backup to the VaultMag drive -------------------------------------------
// Runs only when someone presses Backup: there is no schedule (owner's rule).
// Everything goes to D:\Instar Backup, the layout made by hand on 2026-10-23:
//   01 Book Folder\<book>   a copy of the book folder, new and changed files only
//   02 Settings             the program's settings file
//   03 Snapshots            a dated zip of the book folder + settings, made only
//                           when something changed since the last backup
//   last-backup.json        what VaultMag's INSTAR tab reads
// The book folder is only ever read, and nothing on D: is ever deleted.

use crate::project_workspace::book_folder_path;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs, io,
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

const BACKUP_ROOT: &str = r"D:\Instar Backup";
const STATUS_FILE: &str = "last-backup.json";
const SETTINGS_NAME: &str = "MaggotClaw Games Settings Backup.json";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupStatus {
    /// Seconds since 1970, like every other time the workspace records.
    last_backup_at: String,
    /// The same moment as this computer's clock shows it, for people to read.
    last_backup_local: String,
    book_folder: String,
    files: usize,
    bytes: u64,
    copied: usize,
    settings_saved: bool,
    /// The zip made by this backup, or None when nothing had changed.
    snapshot: Option<String>,
    fingerprint: String,
    program_version: String,
}

fn local_stamp() -> (String, String) {
    // SAFETY: GetLocalTime only fills in the struct it returns.
    let now = unsafe { windows::Win32::System::SystemInformation::GetLocalTime() };
    let date = format!("{:04}-{:02}-{:02}", now.wYear, now.wMonth, now.wDay);
    (
        format!("{date} {:02}:{:02}", now.wHour, now.wMinute),
        format!("{date} {:02}{:02}", now.wHour, now.wMinute),
    )
}

fn all_files(base: &Path, dir: &Path, out: &mut Vec<(String, PathBuf)>) -> Result<(), String> {
    let entries = fs::read_dir(dir).map_err(|_| format!("{} could not be read.", dir.display()))?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            all_files(base, &path, out)?;
        } else if let Ok(rel) = path.strip_prefix(base) {
            out.push((rel.to_string_lossy().to_string(), path.clone()));
        }
    }
    Ok(())
}

fn read_status(root: &Path) -> Option<BackupStatus> {
    let text = fs::read_to_string(root.join(STATUS_FILE)).ok()?;
    serde_json::from_str(&text).ok()
}

/// Zips the book folder (under its own name) and the settings file. Windows'
/// tar was tried first, but it garbles names like "Profiles – Silas Crane".
fn make_snapshot(
    root: &Path,
    book: &Path,
    files: &[(String, PathBuf)],
    settings: &Path,
    name: &str,
) -> Result<String, String> {
    let folder = root.join("03 Snapshots");
    fs::create_dir_all(&folder).map_err(|_| "The 03 Snapshots folder could not be made.".to_string())?;
    let mut file_name = format!("Instar {name}.zip");
    let mut count = 2;
    while folder.join(&file_name).exists() {
        file_name = format!("Instar {name} ({count}).zip");
        count += 1;
    }
    // The unfinished zip only takes its real name once it is complete.
    let partial = folder.join(format!("{file_name}.partial"));
    let book_name = book
        .file_name()
        .map(|value| value.to_string_lossy().to_string())
        .ok_or_else(|| "The book folder has no name.".to_string())?;
    let failed = |_| "The snapshot zip could not be written.".to_string();
    let out = fs::File::create(&partial).map_err(failed)?;
    let mut zip = ZipWriter::new(io::BufWriter::new(out));
    let options = SimpleFileOptions::default()
        .compression_method(CompressionMethod::Deflated)
        .large_file(true);
    let mut entries: Vec<(String, &Path)> = files
        .iter()
        .map(|(rel, path)| (format!("{book_name}/{}", rel.replace('\\', "/")), path.as_path()))
        .collect();
    if settings.exists() {
        entries.push((SETTINGS_NAME.to_string(), settings));
    }
    for (entry, path) in entries {
        let mut source = fs::File::open(path).map_err(|_| format!("{entry} could not be read for the snapshot."))?;
        zip.start_file(entry.as_str(), options).map_err(|_| format!("{entry} could not be added to the snapshot."))?;
        io::copy(&mut source, &mut zip).map_err(|_| format!("{entry} could not be added to the snapshot."))?;
    }
    zip.finish().map_err(|_| "The snapshot zip could not be finished.".to_string())?;
    fs::rename(&partial, folder.join(&file_name))
        .map_err(|_| "The snapshot zip could not be finished.".to_string())?;
    Ok(file_name)
}

fn run_backup(folder: String, settings: String) -> Result<BackupStatus, String> {
    if !Path::new(r"D:\").exists() {
        return Err("The VaultMag drive (D:) is not connected. Nothing was backed up.".to_string());
    }
    let book = book_folder_path(&folder)?;
    if !book.is_dir() {
        return Err(format!("The book folder was not found: {}", book.display()));
    }
    let root = PathBuf::from(BACKUP_ROOT);
    let previous = read_status(&root);

    let mut files = Vec::new();
    all_files(&book, &book, &mut files)?;
    files.sort();

    // 01: copy what is new or changed. fs::copy keeps the file's modified
    // time, so size + time is enough to tell a file is already there.
    let book_name = book.file_name().ok_or_else(|| "The book folder has no name.".to_string())?;
    let mirror = root.join("01 Book Folder").join(book_name);
    let mut hasher = Sha256::new();
    let mut bytes = 0u64;
    let mut copied = 0usize;
    for (rel, path) in &files {
        let meta = fs::metadata(path).map_err(|_| format!("{rel} could not be read."))?;
        let modified = meta.modified().ok();
        let nanos = modified
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map(|value| value.as_nanos())
            .unwrap_or(0);
        hasher.update(format!("{rel}\t{}\t{nanos}\n", meta.len()).as_bytes());
        bytes += meta.len();
        let target = mirror.join(rel);
        let current = fs::metadata(&target)
            .map(|have| have.len() == meta.len() && have.modified().ok() == modified)
            .unwrap_or(false);
        if current {
            continue;
        }
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(|_| format!("A folder for {rel} could not be made on D:."))?;
        }
        fs::copy(path, &target).map_err(|_| format!("{rel} could not be copied to D:."))?;
        copied += 1;
    }

    // 02: the settings as the program has them right now.
    let settings_path = root.join("02 Settings").join(SETTINGS_NAME);
    let settings_saved = !settings.trim().is_empty()
        && fs::read_to_string(&settings_path).map(|have| have != settings).unwrap_or(true);
    if settings_saved {
        fs::create_dir_all(root.join("02 Settings"))
            .map_err(|_| "The 02 Settings folder could not be made.".to_string())?;
        fs::write(&settings_path, settings.as_bytes())
            .map_err(|_| "The settings file could not be saved to D:.".to_string())?;
    }
    if settings_path.exists() {
        hasher.update(fs::read(&settings_path).unwrap_or_default());
    }
    let fingerprint = format!("{:x}", hasher.finalize());

    // 03: a dated zip, only when something changed since the last backup.
    let (readable, file_stamp) = local_stamp();
    let changed = previous.as_ref().map(|last| last.fingerprint != fingerprint).unwrap_or(true);
    let snapshot = if changed {
        Some(make_snapshot(&root, &book, &files, &settings_path, &file_stamp)?)
    } else {
        None
    };

    let status = BackupStatus {
        last_backup_at: std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|value| value.as_secs().to_string())
            .unwrap_or_else(|_| "0".to_string()),
        last_backup_local: readable,
        book_folder: book.display().to_string(),
        files: files.len(),
        bytes,
        copied,
        settings_saved,
        snapshot,
        fingerprint,
        program_version: env!("CARGO_PKG_VERSION").to_string(),
    };
    let text = serde_json::to_vec_pretty(&status)
        .map_err(|_| "The backup record could not be prepared.".to_string())?;
    let temporary = root.join(format!("{STATUS_FILE}.tmp"));
    fs::write(&temporary, text).map_err(|_| "The backup record could not be saved.".to_string())?;
    fs::rename(&temporary, root.join(STATUS_FILE))
        .map_err(|_| "The backup record could not be finalized.".to_string())?;
    Ok(status)
}

/// Backs everything up to D:\Instar Backup. Only ever called by the Backup button.
#[tauri::command]
pub async fn backup_to_vault(folder: String, settings: String) -> Result<BackupStatus, String> {
    tauri::async_runtime::spawn_blocking(move || run_backup(folder, settings))
        .await
        .map_err(|_| "The backup stopped unexpectedly.".to_string())?
}

/// The last backup, or None if there has not been one (or D: is not connected).
#[tauri::command]
pub fn last_vault_backup() -> Option<BackupStatus> {
    read_status(Path::new(BACKUP_ROOT))
}
