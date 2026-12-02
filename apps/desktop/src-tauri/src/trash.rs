//! The app's soft-delete area (`<data root>/trash`). Disabling a target copy,
//! updating or removing a library skill, or replacing a folder moves the old
//! folder here instead of deleting it. Entries are only ever removed
//! permanently through an explicit, confirmed purge from the Settings screen.
//!
//! Each entry is `<label>-<unix ms>/` holding the folder under its own name
//! and a record (`RECORD_FILE`) of what it was and why it was set aside. The
//! record names a skill folder and a tool, never a path: restoring works out
//! where it goes from today's library and tool folders. Entries from before
//! records existed are the folder itself, read from their label
//! (`library-<folder>`, `<tool>-<folder>[-replaced|-disabled]`, `variants-<folder>`).

use crate::fs_ops::{
    default_data_root, read_json_store, unique_timestamped_path, unix_ms, write_json_store, SOURCE_MARKER_FILE,
};
use crate::targets;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

const DAY_MS: u128 = 24 * 60 * 60 * 1000;
/// What a trash entry is and why it is there.
pub(crate) const RECORD_FILE: &str = ".skills-manage-trash.json";
/// A skill's tool versions set aside within this long after the skill itself
/// went with it.
const PAIR_WINDOW_MS: u128 = 60 * 1000;
/// Restoring would replace what is there now: the user has to confirm.
pub const NEEDS_CONFIRM: &str = "Something is already in its place. Confirm to replace it.";

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashSummary {
    pub path: String,
    pub entries: usize,
    pub total_bytes: u64,
    /// Entries older than the requested age (what a purge would remove).
    pub purgeable_entries: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PurgeResult {
    pub removed: usize,
    pub failed: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum TrashKind {
    /// A shared-library skill.
    Library,
    /// A folder in a tool's skills folder.
    Tool,
    /// A library skill's tool versions (they go back with the skill).
    Variants,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum TrashReason {
    /// Removed from the library.
    Removed,
    /// Set aside when a program took over installing the skill.
    Program,
    /// The version an update replaced.
    Updated,
    /// The version a restore replaced.
    Restored,
    /// A tool's managed copy, taken away when it was disabled or refreshed.
    Disabled,
    /// The user's own folder, replaced on request.
    Replaced,
    /// A copy the tool had switched off, set aside when the skill was enabled.
    ToolDisabled,
    /// Set aside before records were kept.
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TrashRecord {
    pub kind: TrashKind,
    pub reason: TrashReason,
    /// The skill's folder name.
    pub folder: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_id: Option<String>,
    /// Tools the skill was enabled in when it was removed from the library.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub enabled_in: Vec<String>,
}

impl TrashRecord {
    pub(crate) fn library(folder: &str, reason: TrashReason) -> Self {
        Self { kind: TrashKind::Library, reason, folder: folder.to_string(), target_id: None, enabled_in: Vec::new() }
    }

    pub(crate) fn tool(target_id: &str, folder: &str, reason: TrashReason) -> Self {
        Self {
            kind: TrashKind::Tool,
            reason,
            folder: folder.to_string(),
            target_id: Some(target_id.to_string()),
            enabled_in: Vec::new(),
        }
    }

    pub(crate) fn variants(folder: &str, reason: TrashReason) -> Self {
        Self { kind: TrashKind::Variants, reason, folder: folder.to_string(), target_id: None, enabled_in: Vec::new() }
    }

    fn label(&self) -> String {
        match (self.kind, self.reason) {
            (TrashKind::Library, _) => format!("library-{}", self.folder),
            (TrashKind::Variants, _) => format!("variants-{}", self.folder),
            (TrashKind::Tool, reason) => {
                let target = self.target_id.as_deref().unwrap_or("tool");
                let suffix = match reason {
                    TrashReason::Replaced => "-replaced",
                    TrashReason::ToolDisabled => "-disabled",
                    _ => "",
                };
                format!("{target}-{}{suffix}", self.folder)
            }
        }
    }
}

/// A folder just moved to the trash.
#[derive(Debug)]
pub(crate) struct Trashed {
    /// The trash entry's name (what the UI restores by).
    pub id: String,
    entry: PathBuf,
    content: PathBuf,
}

impl Trashed {
    /// Undo the move (when the step that followed it failed).
    pub(crate) fn put_back(self, original: &Path) -> Result<(), String> {
        fs::rename(&self.content, original)
            .map_err(|error| format!("Could not put {} back: {error}", original.display()))?;
        remove_entry_shell(&self.entry);
        Ok(())
    }
}

pub(crate) fn trash_root(data_root: &Path) -> PathBuf {
    data_root.join("trash")
}

/// Move `path` into a new trash entry with `record`. The record is written
/// after the move; if that fails the entry is still read from its label.
pub(crate) fn move_to_trash(data_root: &Path, path: &Path, record: &TrashRecord) -> Result<Trashed, String> {
    let root = trash_root(data_root);
    fs::create_dir_all(&root).map_err(|error| format!("Could not create the trash folder: {error}"))?;
    let entry = unique_timestamped_path(&root, &record.label());
    fs::create_dir(&entry).map_err(|error| format!("Could not create a trash entry: {error}"))?;
    let content = entry.join(&record.folder);
    if let Err(error) = fs::rename(path, &content) {
        let _ = fs::remove_dir(&entry);
        return Err(format!("Could not move {} to the trash: {error}", path.display()));
    }
    let _ = write_json_store(&entry.join(RECORD_FILE), record);
    let id = entry.file_name().map(|name| name.to_string_lossy().to_string()).unwrap_or_default();
    Ok(Trashed { id, entry, content })
}

/// Remove what is left of an entry once its folder moved out: the record
/// and the then-empty entry folder. Never removes anything else.
fn remove_entry_shell(entry: &Path) {
    let _ = fs::remove_file(entry.join(RECORD_FILE));
    let _ = fs::remove_dir(entry);
}

pub fn trash_summary(older_than_days: u32) -> Result<TrashSummary, String> {
    trash_summary_with_root(&default_data_root()?, older_than_days, unix_ms())
}

pub fn purge_trash(older_than_days: u32) -> Result<PurgeResult, String> {
    purge_trash_with_root(&default_data_root()?, older_than_days, unix_ms())
}

fn trash_summary_with_root(
    data_root: &Path,
    older_than_days: u32,
    now_ms: u128,
) -> Result<TrashSummary, String> {
    let root = trash_root(data_root);
    let mut summary = TrashSummary {
        path: root.display().to_string(),
        entries: 0,
        total_bytes: 0,
        purgeable_entries: 0,
    };
    let Ok(entries) = fs::read_dir(&root) else {
        return Ok(summary);
    };

    let cutoff = cutoff_ms(older_than_days, now_ms);
    for entry in entries.flatten() {
        summary.entries += 1;
        summary.total_bytes += size_on_disk(&entry.path());
        if is_older_than(&entry.file_name().to_string_lossy(), cutoff) {
            summary.purgeable_entries += 1;
        }
    }

    Ok(summary)
}

fn purge_trash_with_root(
    data_root: &Path,
    older_than_days: u32,
    now_ms: u128,
) -> Result<PurgeResult, String> {
    let root = trash_root(data_root);
    let mut result = PurgeResult {
        removed: 0,
        failed: 0,
    };
    let Ok(entries) = fs::read_dir(&root) else {
        return Ok(result);
    };

    let cutoff = cutoff_ms(older_than_days, now_ms);
    for entry in entries.flatten() {
        if !is_older_than(&entry.file_name().to_string_lossy(), cutoff) {
            continue;
        }
        let path = entry.path();
        // `remove_dir_all` does not follow symlinks/junctions, so nothing
        // outside the trash folder can be removed through a link.
        let removed = match entry.file_type() {
            Ok(file_type) if file_type.is_dir() => fs::remove_dir_all(&path),
            Ok(file_type) if file_type.is_symlink() => {
                fs::remove_dir(&path).or_else(|_| fs::remove_file(&path))
            }
            _ => fs::remove_file(&path),
        };
        match removed {
            Ok(()) => result.removed += 1,
            Err(_) => result.failed += 1,
        }
    }

    Ok(result)
}

fn cutoff_ms(older_than_days: u32, now_ms: u128) -> u128 {
    now_ms.saturating_sub(u128::from(older_than_days) * DAY_MS)
}

/// Trash entries are named `<label>-<unix ms>[-n]`; the timestamp is the last
/// 13-digit segment. Entries without one are never purged automatically.
fn is_older_than(name: &str, cutoff_ms: u128) -> bool {
    trashed_at_ms(name).is_some_and(|stamp| stamp < cutoff_ms)
}

fn trashed_at_ms(name: &str) -> Option<u128> {
    name.rsplit('-')
        .find(|segment| segment.len() == 13 && segment.bytes().all(|byte| byte.is_ascii_digit()))
        .and_then(|segment| segment.parse().ok())
}

fn size_on_disk(path: &Path) -> u64 {
    let Ok(metadata) = fs::symlink_metadata(path) else {
        return 0;
    };
    if metadata.is_file() {
        return metadata.len();
    }
    if !metadata.is_dir() {
        return 0;
    }
    fs::read_dir(path)
        .map(|entries| {
            entries
                .flatten()
                .map(|entry| size_on_disk(&entry.path()))
                .sum()
        })
        .unwrap_or(0)
}

/// One trash entry as read from disk.
struct Entry {
    id: String,
    path: PathBuf,
    /// The folder that goes back.
    content: PathBuf,
    record: TrashRecord,
    trashed_at: u128,
}

/// The label of an entry's name: `<label>-<13-digit ms>[-n]`.
fn label_of(name: &str) -> Option<&str> {
    let segments: Vec<&str> = name.rsplitn(3, '-').collect();
    let is_stamp = |segment: &str| segment.len() == 13 && segment.bytes().all(|byte| byte.is_ascii_digit());
    match segments.as_slice() {
        [last, stamp, label] if !is_stamp(last) && last.bytes().all(|byte| byte.is_ascii_digit()) && is_stamp(stamp) => {
            Some(*label)
        }
        [stamp, rest @ ..] if is_stamp(stamp) => {
            let length = name.len() - stamp.len() - 1;
            (!rest.is_empty()).then(|| &name[..length])
        }
        _ => None,
    }
}

/// What an entry without a record was, from its label.
fn record_from_label(label: &str) -> Option<TrashRecord> {
    if let Some(folder) = label.strip_prefix("library-") {
        return Some(TrashRecord::library(folder, TrashReason::Unknown));
    }
    if let Some(folder) = label.strip_prefix("variants-") {
        return Some(TrashRecord::variants(folder, TrashReason::Unknown));
    }
    // Longest id first: "vs-code" must not be read as a tool "vs".
    let mut ids: Vec<&str> = targets::toggleable_target_ids().to_vec();
    ids.sort_by_key(|id| std::cmp::Reverse(id.len()));
    let id = ids.into_iter().find(|id| label.starts_with(&format!("{id}-")))?;
    let rest = &label[id.len() + 1..];
    let (folder, reason) = if let Some(folder) = rest.strip_suffix("-replaced") {
        (folder, TrashReason::Replaced)
    } else if let Some(folder) = rest.strip_suffix("-disabled") {
        (folder, TrashReason::ToolDisabled)
    } else {
        (rest, TrashReason::Unknown)
    };
    Some(TrashRecord::tool(id, folder, reason))
}

/// A single folder name that stays inside its parent. Windows drops a
/// trailing dot or space (`...` would be the parent itself) and maps device
/// names such as `NUL` elsewhere, so those are refused too.
fn is_plain_folder_name(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or_default().trim_end().to_lowercase();
    // COM0-9 and LPT0-9, superscript digits included.
    let numbered = |prefix: &str| {
        stem.strip_prefix(prefix).is_some_and(|rest| {
            let mut chars = rest.chars();
            matches!((chars.next(), chars.next()), (Some('0'..='9' | '\u{b9}' | '\u{b2}' | '\u{b3}'), None))
        })
    };
    !name.is_empty()
        && !name.ends_with(['.', ' '])
        && !name.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
        && !name.chars().any(char::is_control)
        && !["con", "prn", "aux", "nul", "conin$", "conout$"].contains(&stem.as_str())
        && !numbered("com")
        && !numbered("lpt")
}

fn read_entry(path: &Path) -> Option<Entry> {
    let id = path.file_name()?.to_string_lossy().to_string();
    let trashed_at = trashed_at_ms(&id)?;
    let record_path = path.join(RECORD_FILE);
    let (record, content) = match read_json_store::<Option<TrashRecord>>(&record_path).ok().flatten() {
        Some(record) => {
            let content = path.join(&record.folder);
            (record, content)
        }
        // No record (older entry, or the record could not be written).
        None => {
            let record = record_from_label(label_of(&id)?)?;
            let inner = path.join(&record.folder);
            let content = if inner.is_dir() && !path.join("SKILL.md").exists() { inner } else { path.to_path_buf() };
            (record, content)
        }
    };
    if !is_plain_folder_name(&record.folder) || !content.is_dir() {
        return None;
    }
    if let Some(target_id) = &record.target_id {
        if !targets::toggleable_target_ids().contains(&target_id.as_str()) {
            return None;
        }
    }
    Some(Entry { id, path: path.to_path_buf(), content, record, trashed_at })
}

fn read_entries(data_root: &Path) -> Vec<Entry> {
    let Ok(entries) = fs::read_dir(trash_root(data_root)) else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
        .filter_map(|entry| read_entry(&entry.path()))
        .collect()
}

/// Entries the user can bring back: library skills, and their own folders
/// that a tool's copy replaced. Managed copies are left out (the library still
/// has them), as are a skill's tool versions (they go back with the skill).
/// Both kinds had a SKILL.md when they were set aside, so a folder without one
/// (an entry shell left behind) is never offered.
fn restorable(entry: &Entry) -> bool {
    let kind = match entry.record.kind {
        TrashKind::Library => true,
        TrashKind::Tool => entry.record.reason == TrashReason::Replaced,
        TrashKind::Variants => false,
    };
    kind && entry.content.join("SKILL.md").is_file()
}

/// When putting the displaced folder back fails too, say how to get it back.
fn put_back_or_say(displaced: Option<Trashed>, destination: &Path, error: String, how: &str) -> String {
    match displaced.map(|displaced| displaced.put_back(destination)) {
        Some(Err(_)) => format!("{error} {how}"),
        _ => error,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashItem {
    pub id: String,
    /// The name in its SKILL.md, else its folder name.
    pub name: String,
    pub folder: String,
    pub kind: TrashKind,
    pub target_id: Option<String>,
    pub reason: TrashReason,
    pub trashed_at: u128,
    /// The GitHub commit it was at, when it came from GitHub.
    pub version: Option<String>,
    /// Something is in its place now (restoring replaces it, after a confirm).
    pub occupied: bool,
    /// Why it can't be restored now: "program" (a program installs this skill
    /// now) or "occupied" (the tool has a folder of the user's own there).
    pub blocked: Option<String>,
    /// Tools it was enabled in when it was removed from the library.
    pub enabled_in: Vec<String>,
}

pub fn list_trash() -> Result<Vec<TrashItem>, String> {
    list_with_roots(&default_data_root()?, &tool_roots()?)
}

fn tool_roots() -> Result<Vec<(&'static str, PathBuf)>, String> {
    targets::toggleable_target_ids()
        .iter()
        .map(|id| targets::target_root_for(id).map(|root| (*id, root)))
        .collect()
}

fn root_for<'a>(roots: &'a [(&str, PathBuf)], target_id: &str) -> Option<&'a PathBuf> {
    roots.iter().find(|(id, _)| *id == target_id).map(|(_, root)| root)
}

/// Newest first.
fn list_with_roots(data_root: &Path, roots: &[(&str, PathBuf)]) -> Result<Vec<TrashItem>, String> {
    let programs = crate::programs::program_skill_names(data_root)?;
    let mut items: Vec<TrashItem> = read_entries(data_root)
        .into_iter()
        .filter(restorable)
        .map(|entry| {
            let record = &entry.record;
            let (occupied, blocked) = match record.kind {
                TrashKind::Tool => {
                    let destination = record
                        .target_id
                        .as_deref()
                        .and_then(|id| root_for(roots, id))
                        .map(|root| root.join(&record.folder));
                    let occupied = destination.as_ref().is_some_and(|path| path.exists());
                    let managed = destination.as_ref().is_some_and(|path| {
                        is_managed_copy(data_root, path, &record.folder, record.target_id.as_deref().unwrap_or_default())
                    });
                    (occupied, (occupied && !managed).then(|| "occupied".to_string()))
                }
                _ => {
                    let program = programs.iter().any(|name| name.eq_ignore_ascii_case(&record.folder));
                    (library_path(data_root, &record.folder).exists(), program.then(|| "program".to_string()))
                }
            };
            TrashItem {
                name: skill_name(&entry.content).unwrap_or_else(|| record.folder.clone()),
                version: recorded_commit(&entry.content),
                id: entry.id.clone(),
                folder: record.folder.clone(),
                kind: record.kind,
                target_id: record.target_id.clone(),
                reason: record.reason,
                trashed_at: entry.trashed_at,
                occupied,
                blocked,
                enabled_in: record.enabled_in.clone(),
            }
        })
        .collect();
    items.sort_by(|left, right| right.trashed_at.cmp(&left.trashed_at).then(left.id.cmp(&right.id)));
    Ok(items)
}

/// The restorable entries under `data_root`, for other modules' tests.
#[cfg(test)]
pub(crate) fn list_trash_in(data_root: &Path) -> Vec<TrashItem> {
    list_with_roots(data_root, &[]).unwrap()
}

fn library_path(data_root: &Path, folder: &str) -> PathBuf {
    data_root.join("library").join(folder)
}

fn is_managed_copy(data_root: &Path, path: &Path, folder: &str, target_id: &str) -> bool {
    targets::is_managed_target_copy(path, &library_path(data_root, folder), target_id)
}

fn skill_name(dir: &Path) -> Option<String> {
    crate::github::skill_md_name(&fs::read_to_string(dir.join("SKILL.md")).ok()?)
}

fn recorded_commit(dir: &Path) -> Option<String> {
    let source: serde_json::Value = serde_json::from_str(&fs::read_to_string(dir.join(SOURCE_MARKER_FILE)).ok()?).ok()?;
    let commit = source.get("syncedCommit")?.as_str()?;
    (!commit.is_empty()).then(|| commit.chars().take(7).collect())
}

fn find_entry(data_root: &Path, id: &str) -> Result<Entry, String> {
    let missing = || "That item is no longer in the trash.".to_string();
    if !is_plain_folder_name(id) {
        return Err(missing());
    }
    read_entry(&trash_root(data_root).join(id)).ok_or_else(missing)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreResult {
    pub name: String,
    pub kind: TrashKind,
    pub target_id: Option<String>,
    /// It replaced what was in its place (now in the trash).
    pub replaced: bool,
    /// Tools it is enabled in again, or whose copies were refreshed.
    pub tools: Vec<String>,
    /// Tools where that failed.
    pub failed_tools: Vec<String>,
}

/// Bring an entry back. `replace_current`: what is in its place now goes to
/// the trash first (the UI asks before setting it).
pub fn restore_trash_entry(id: String, replace_current: bool) -> Result<RestoreResult, String> {
    restore_with_roots(&default_data_root()?, &tool_roots()?, &id, replace_current)
}

fn restore_with_roots(
    data_root: &Path,
    roots: &[(&str, PathBuf)],
    id: &str,
    replace_current: bool,
) -> Result<RestoreResult, String> {
    let entry = find_entry(data_root, id)?;
    if !restorable(&entry) {
        return Err("That item can't be restored.".to_string());
    }
    match entry.record.kind {
        TrashKind::Tool => restore_tool_folder(data_root, roots, entry, replace_current),
        _ => restore_library_skill(data_root, roots, entry, replace_current),
    }
}

fn restore_library_skill(
    data_root: &Path,
    roots: &[(&str, PathBuf)],
    entry: Entry,
    replace_current: bool,
) -> Result<RestoreResult, String> {
    let folder = entry.record.folder.clone();
    let name = skill_name(&entry.content).unwrap_or_else(|| folder.clone());
    if crate::programs::program_skill_names(data_root)?.iter().any(|known| known.eq_ignore_ascii_case(&folder)) {
        return Err(format!("{name} is installed by its own program now, so it can't be restored."));
    }
    let destination = library_path(data_root, &folder);
    let replaced = destination.exists();
    if replaced && !replace_current {
        return Err(NEEDS_CONFIRM.to_string());
    }
    // The tool versions set aside with it (same skill, within a minute after).
    let versions = read_entries(data_root)
        .into_iter()
        .filter(|other| {
            other.record.kind == TrashKind::Variants
                && other.record.folder.eq_ignore_ascii_case(&folder)
                && other.trashed_at >= entry.trashed_at
                && other.trashed_at - entry.trashed_at <= PAIR_WINDOW_MS
        })
        .min_by_key(|other| other.trashed_at);

    fs::create_dir_all(data_root.join("library"))
        .map_err(|error| format!("Could not create the shared library: {error}"))?;
    let displaced = if replaced {
        Some(move_to_trash(data_root, &destination, &TrashRecord::library(&folder, TrashReason::Restored))?)
    } else {
        None
    };
    if let Err(error) = fs::rename(&entry.content, &destination) {
        let how = "What was there is in the trash; restore it from there.";
        return Err(put_back_or_say(displaced, &destination, format!("Could not restore {name}: {error}"), how));
    }
    remove_entry_shell(&entry.path);

    // 4. Its tool versions go back too; if that fails the current ones stay.
    if let Some(versions) = versions {
        let current = crate::variants::variants_dir(data_root, &folder);
        let set_aside = if current.exists() {
            move_to_trash(data_root, &current, &TrashRecord::variants(&folder, TrashReason::Restored)).map(Some)
        } else {
            Ok(None)
        };
        if let Ok(set_aside) = set_aside {
            let moved = current
                .parent()
                .map_or(Ok(()), fs::create_dir_all)
                .and_then(|_| fs::rename(&versions.content, &current));
            match moved {
                Ok(()) => remove_entry_shell(&versions.path),
                Err(_) => {
                    if let Some(set_aside) = set_aside {
                        let _ = set_aside.put_back(&current);
                    }
                }
            }
        }
    }

    let (tools, failed_tools) = if replaced {
        targets::refresh_managed_copies(&destination, data_root, roots)
    } else {
        let mut enabled = Vec::new();
        let mut failed = Vec::new();
        for target_id in &entry.record.enabled_in {
            let Some(root) = root_for(roots, target_id) else { continue };
            let tool = targets::target_name_for(target_id).unwrap_or(target_id).to_string();
            // Something of the same name came into the tool since: leave it,
            // the user can enable the skill there by hand.
            if fs::symlink_metadata(root.join(&folder)).is_ok() {
                failed.push(tool);
                continue;
            }
            match targets::set_skill_target_enabled_with_root(&destination, target_id, true, data_root, root) {
                Ok(_) => enabled.push(tool),
                Err(_) => failed.push(tool),
            }
        }
        (enabled, failed)
    };
    Ok(RestoreResult { name, kind: TrashKind::Library, target_id: None, replaced, tools, failed_tools })
}

fn restore_tool_folder(
    data_root: &Path,
    roots: &[(&str, PathBuf)],
    entry: Entry,
    replace_current: bool,
) -> Result<RestoreResult, String> {
    let record = &entry.record;
    let target_id = record.target_id.clone().unwrap_or_default();
    let tool = targets::target_name_for(&target_id).unwrap_or(&target_id).to_string();
    let root = root_for(roots, &target_id).ok_or_else(|| format!("Unknown tool: {target_id}"))?;
    let name = skill_name(&entry.content).unwrap_or_else(|| record.folder.clone());
    let destination = root.join(&record.folder);
    let replaced = destination.exists();
    if replaced {
        // Only the app's own copy is ever set aside; a folder of the user's stays.
        if !is_managed_copy(data_root, &destination, &record.folder, &target_id) {
            return Err(format!(
                "{tool} already has a folder named {} that Skills Manage doesn't manage. Move it first.",
                record.folder
            ));
        }
        if !replace_current {
            return Err(NEEDS_CONFIRM.to_string());
        }
    }
    fs::create_dir_all(root).map_err(|error| format!("Could not create {}: {error}", root.display()))?;
    let displaced = if replaced {
        Some(move_to_trash(
            data_root,
            &destination,
            &TrashRecord::tool(&target_id, &record.folder, TrashReason::Disabled),
        )?)
    } else {
        None
    };
    if let Err(error) = fs::rename(&entry.content, &destination) {
        // A managed copy isn't listed in the trash; enabling the skill makes a new one.
        let how = "Enable the skill in that tool again to get a fresh copy.";
        return Err(put_back_or_say(displaced, &destination, format!("Could not restore {name}: {error}"), how));
    }
    remove_entry_shell(&entry.path);
    Ok(RestoreResult {
        name,
        kind: TrashKind::Tool,
        target_id: Some(target_id),
        replaced,
        tools: vec![tool],
        failed_tools: Vec::new(),
    })
}

/// What restoring an old version would change in the current library skill:
/// `−` lines are the current version's, `+` lines the trash copy's (the same
/// direction as an update preview).
pub fn compare_trash_entry(id: String) -> Result<Vec<crate::diff::FileChange>, String> {
    compare_with_root(&default_data_root()?, &id)
}

fn compare_with_root(data_root: &Path, id: &str) -> Result<Vec<crate::diff::FileChange>, String> {
    let entry = find_entry(data_root, id)?;
    let current = library_path(data_root, &entry.record.folder);
    if entry.record.kind != TrashKind::Library || !current.is_dir() {
        return Err("There is no current version to compare with.".to_string());
    }
    crate::diff::compare_dirs(&current, &entry.content)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fs_ops::test_temp_dir;

    const NOW: u128 = 1_800_000_000_000;

    /// The UI tells these errors apart by their text (src/lib/api.ts).
    #[test]
    fn the_errors_the_interface_reacts_to_match_its_copies() {
        let api = include_str!("../../src/lib/api.ts");
        for text in [NEEDS_CONFIRM, crate::github::PREVIEW_CLOSED, crate::github::PREVIEW_CHANGED] {
            assert!(api.contains(&format!("\"{text}\"")), "src/lib/api.ts must have {text:?} as a constant");
        }
    }

    #[test]
    fn parses_timestamp_from_old_and_new_names() {
        assert_eq!(trashed_at_ms("codex-my-skill-1718000000000"), Some(1_718_000_000_000));
        assert_eq!(trashed_at_ms("library-x-1718000000000-2"), Some(1_718_000_000_000));
        assert_eq!(trashed_at_ms("no-stamp-here"), None);
    }

    #[test]
    fn reads_what_an_entry_was_from_its_label() {
        assert_eq!(label_of("library-pdf-tools-1718000000000"), Some("library-pdf-tools"));
        assert_eq!(label_of("library-x-1718000000000-2"), Some("library-x"));
        assert_eq!(label_of("hand-made-folder"), None);
        assert_eq!(record_from_label("library-pdf-tools"), Some(TrashRecord::library("pdf-tools", TrashReason::Unknown)));
        assert_eq!(
            record_from_label("vs-code-my-skill-replaced"),
            Some(TrashRecord::tool("vs-code", "my-skill", TrashReason::Replaced))
        );
        assert_eq!(
            record_from_label("claude-code-paused-disabled"),
            Some(TrashRecord::tool("claude-code", "paused", TrashReason::ToolDisabled))
        );
        assert_eq!(record_from_label("codex-docx"), Some(TrashRecord::tool("codex", "docx", TrashReason::Unknown)));
        assert_eq!(record_from_label("someone-elses"), None);
    }

    #[test]
    fn purges_only_entries_older_than_cutoff() {
        let data_root = test_temp_dir("trash-purge");
        let trash = trash_root(&data_root);
        let old = trash.join(format!("codex-old-{}", NOW - 40 * DAY_MS));
        let fresh = trash.join(format!("codex-fresh-{}", NOW - DAY_MS));
        let unknown = trash.join("hand-made-folder");
        for dir in [&old, &fresh, &unknown] {
            fs::create_dir_all(dir).unwrap();
            fs::write(dir.join("SKILL.md"), "# x\n").unwrap();
        }

        let summary = trash_summary_with_root(&data_root, 30, NOW).unwrap();
        assert_eq!(summary.entries, 3);
        assert_eq!(summary.purgeable_entries, 1);
        assert!(summary.total_bytes > 0);

        let result = purge_trash_with_root(&data_root, 30, NOW).unwrap();
        assert_eq!(result, PurgeResult { removed: 1, failed: 0 });
        assert!(!old.exists());
        assert!(fresh.exists());
        assert!(unknown.exists());

        fs::remove_dir_all(data_root).unwrap();
    }

    #[test]
    fn missing_trash_is_empty() {
        let data_root = test_temp_dir("trash-missing");
        let summary = trash_summary_with_root(&data_root, 30, NOW).unwrap();
        assert_eq!(summary.entries, 0);
        assert_eq!(
            purge_trash_with_root(&data_root, 30, NOW).unwrap(),
            PurgeResult { removed: 0, failed: 0 }
        );
    }

    fn library_skill(data_root: &Path, folder: &str, body: &str) -> PathBuf {
        let dir = library_path(data_root, folder);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("SKILL.md"), format!("---\nname: {folder}\n---\n{body}\n")).unwrap();
        dir
    }

    #[test]
    fn a_removed_skill_comes_back_enabled_where_it_was() {
        let data_root = test_temp_dir("trash-restore-removed");
        let codex = data_root.join("codex-root");
        let claude = data_root.join("claude-root");
        let roots = [("codex", codex.clone()), ("claude-code", claude.clone())];
        let skill = library_skill(&data_root, "docx", "v1");
        targets::set_skill_target_enabled_with_root(&skill, "codex", true, &data_root, &codex).unwrap();
        targets::set_skill_target_enabled_with_root(&skill, "claude-code", true, &data_root, &claude).unwrap();
        let versions = crate::variants::variants_dir(&data_root, "docx").join("claude-code");
        fs::create_dir_all(&versions).unwrap();
        fs::write(versions.join("SKILL.md"), "claude version").unwrap();

        let removed =
            targets::remove_skill_from_library_with_roots(&skill, &data_root, &roots, TrashReason::Removed).unwrap();
        assert!(!skill.exists() && !codex.join("docx").exists());
        let items = list_with_roots(&data_root, &roots).unwrap();
        assert_eq!(items.len(), 1, "only the library skill is listed, not the copies: {items:?}");
        assert_eq!(items[0].id, removed.trash_id);
        assert_eq!(
            (items[0].reason, items[0].occupied, items[0].enabled_in.clone()),
            (TrashReason::Removed, false, vec!["codex".to_string(), "claude-code".to_string()])
        );
        // Since then the user put a folder of their own named docx in Claude Code.
        fs::create_dir_all(claude.join("docx")).unwrap();
        fs::write(claude.join("docx").join("SKILL.md.disabled"), "mine").unwrap();
        fs::create_dir_all(codex.join("other")).unwrap();

        let restored = restore_with_roots(&data_root, &roots, &removed.trash_id, false).unwrap();
        assert_eq!((restored.tools.clone(), restored.failed_tools.clone()), (vec!["Codex".to_string()], vec!["Claude Code".to_string()]));
        assert!(skill.join("SKILL.md").is_file());
        assert!(targets::is_managed_target_copy(&codex.join("docx"), &skill, "codex"));
        assert_eq!(fs::read_to_string(claude.join("docx").join("SKILL.md.disabled")).unwrap(), "mine", "left alone");
        assert_eq!(fs::read_to_string(versions.join("SKILL.md")).unwrap(), "claude version", "tool versions came back too");
        assert!(!trash_root(&data_root).join(&removed.trash_id).exists());
        let _ = fs::remove_dir_all(data_root);
    }

    #[test]
    fn an_old_version_replaces_the_current_one_only_after_a_confirm() {
        let data_root = test_temp_dir("trash-restore-rollback");
        let codex = data_root.join("codex-root");
        let roots = [("codex", codex.clone())];
        let skill = library_skill(&data_root, "pdf", "old");
        let old = move_to_trash(&data_root, &skill, &TrashRecord::library("pdf", TrashReason::Updated)).unwrap();
        library_skill(&data_root, "pdf", "new");
        targets::set_skill_target_enabled_with_root(&skill, "codex", true, &data_root, &codex).unwrap();

        let items = list_with_roots(&data_root, &roots).unwrap();
        assert!(items[0].occupied);
        let changes = compare_with_root(&data_root, &old.id).unwrap();
        assert_eq!(changes.len(), 1);
        assert!(changes[0].lines.iter().any(|line| line.kind == "del" && line.text == "new"), "current is −");
        assert!(changes[0].lines.iter().any(|line| line.kind == "add" && line.text == "old"), "restoring brings +");

        assert_eq!(restore_with_roots(&data_root, &roots, &old.id, false).unwrap_err(), NEEDS_CONFIRM);
        assert!(fs::read_to_string(skill.join("SKILL.md")).unwrap().contains("new"));

        let restored = restore_with_roots(&data_root, &roots, &old.id, true).unwrap();
        assert!(restored.replaced);
        assert!(fs::read_to_string(skill.join("SKILL.md")).unwrap().contains("old"));
        assert!(fs::read_to_string(codex.join("pdf").join("SKILL.md")).unwrap().contains("old"), "tool copy refreshed");
        let items = list_with_roots(&data_root, &roots).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].reason, TrashReason::Restored, "the newer version can be brought back in turn");
        let _ = fs::remove_dir_all(data_root);
    }

    #[test]
    fn a_replaced_folder_of_the_users_goes_back_without_touching_their_other_folders() {
        let data_root = test_temp_dir("trash-restore-replaced");
        let claude = data_root.join("claude-root");
        let roots = [("claude-code", claude.clone())];
        let skill = library_skill(&data_root, "review", "library");
        fs::create_dir_all(claude.join("review")).unwrap();
        fs::write(claude.join("review").join("SKILL.md"), "mine").unwrap();
        targets::set_skill_target_enabled_with_options(&skill, "claude-code", true, &data_root, &claude, true).unwrap();

        let items = list_with_roots(&data_root, &roots).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!((items[0].kind, items[0].reason, items[0].occupied), (TrashKind::Tool, TrashReason::Replaced, true));
        assert_eq!(items[0].blocked, None, "the app's own copy is in its place");

        let restored = restore_with_roots(&data_root, &roots, &items[0].id, true).unwrap();
        assert_eq!(restored.tools, ["Claude Code"]);
        assert_eq!(fs::read_to_string(claude.join("review").join("SKILL.md")).unwrap(), "mine");

        // Replaced again, then the user puts a folder of their own there: never touched.
        targets::set_skill_target_enabled_with_options(&skill, "claude-code", true, &data_root, &claude, true).unwrap();
        targets::set_skill_target_enabled_with_root(&skill, "claude-code", false, &data_root, &claude).unwrap();
        fs::create_dir_all(claude.join("review")).unwrap();
        fs::write(claude.join("review").join("SKILL.md"), "another of mine").unwrap();
        let items = list_with_roots(&data_root, &roots).unwrap();
        assert_eq!(items[0].blocked.as_deref(), Some("occupied"));
        assert!(restore_with_roots(&data_root, &roots, &items[0].id, true).is_err());
        assert_eq!(fs::read_to_string(claude.join("review").join("SKILL.md")).unwrap(), "another of mine");
        let _ = fs::remove_dir_all(data_root);
    }

    #[test]
    fn entries_from_before_records_are_restored_from_their_name() {
        let data_root = test_temp_dir("trash-restore-legacy");
        let roots: [(&str, PathBuf); 0] = [];
        let legacy = trash_root(&data_root).join("library-pdf-tools-1718000000000");
        fs::create_dir_all(&legacy).unwrap();
        fs::write(legacy.join("SKILL.md"), "---\nname: PDF Tools\n---\n").unwrap();
        fs::write(legacy.join(SOURCE_MARKER_FILE), r#"{"syncedCommit":"abcdef1234567"}"#).unwrap();
        // A disabled copy and a stray folder are not offered.
        fs::create_dir_all(trash_root(&data_root).join("codex-pdf-tools-1718000000001")).unwrap();
        fs::create_dir_all(trash_root(&data_root).join("hand-made-folder")).unwrap();

        let items = list_with_roots(&data_root, &roots).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(
            (items[0].name.as_str(), items[0].folder.as_str(), items[0].reason, items[0].version.as_deref()),
            ("PDF Tools", "pdf-tools", TrashReason::Unknown, Some("abcdef1"))
        );
        restore_with_roots(&data_root, &roots, &items[0].id, false).unwrap();
        assert!(library_path(&data_root, "pdf-tools").join("SKILL.md").is_file());
        assert!(!legacy.exists());
        assert!(restore_with_roots(&data_root, &roots, "../library", false).is_err());
        let _ = fs::remove_dir_all(data_root);
    }

    #[test]
    fn names_windows_would_send_elsewhere_and_empty_entries_are_never_offered() {
        for bad in ["...", "x.", "x ", "NUL", "con.md", "Lpt1", "a/b", "a\\b", "c:x", "a*b", ""] {
            assert!(!is_plain_folder_name(bad), "{bad:?}");
        }
        for bad in ["COM0", "lpt\u{b9}", "conin$", "CONOUT$.txt"] {
            assert!(!is_plain_folder_name(bad), "{bad:?}");
        }
        for good in ["pdf-tools", "foo.bar", "console", "nul-tools", "com10", "代码审查"] {
            assert!(is_plain_folder_name(good), "{good:?}");
        }

        let data_root = test_temp_dir("trash-restore-shells");
        let roots: [(&str, PathBuf); 0] = [];
        library_skill(&data_root, "pdf", "now");
        // A record naming the library itself, and shells a restore or a crash left behind.
        let parent = trash_root(&data_root).join("library-x-1718000000000");
        fs::create_dir_all(parent.join("...")).unwrap();
        write_json_store(&parent.join(RECORD_FILE), &TrashRecord::library("...", TrashReason::Removed)).unwrap();
        fs::create_dir_all(trash_root(&data_root).join("library-pdf-1718000000001")).unwrap();
        fs::write(trash_root(&data_root).join("library-pdf-1718000000001").join("desktop.ini"), "").unwrap();
        fs::create_dir_all(trash_root(&data_root).join("library-pdf-1718000000002").join("pdf")).unwrap();

        assert!(list_with_roots(&data_root, &roots).unwrap().is_empty());
        for id in ["library-x-1718000000000", "library-pdf-1718000000001", "library-pdf-1718000000002"] {
            assert!(restore_with_roots(&data_root, &roots, id, true).is_err(), "{id}");
        }
        assert!(fs::read_to_string(library_path(&data_root, "pdf").join("SKILL.md")).unwrap().contains("now"));
        let _ = fs::remove_dir_all(data_root);
    }

    #[test]
    fn a_skill_a_program_installs_now_is_not_restored() {
        let data_root = test_temp_dir("trash-restore-program");
        let roots: [(&str, PathBuf); 0] = [];
        let skill = library_skill(&data_root, "agent-reach", "old");
        let trashed = move_to_trash(&data_root, &skill, &TrashRecord::library("agent-reach", TrashReason::Program)).unwrap();
        write_json_store(&data_root.join("program-updates.json"), &serde_json::json!({ "agent-reach": ["agent-reach", "update"] }))
            .unwrap();

        let items = list_with_roots(&data_root, &roots).unwrap();
        assert_eq!(items[0].blocked.as_deref(), Some("program"));
        assert!(restore_with_roots(&data_root, &roots, &trashed.id, false).is_err());
        assert!(!skill.exists());
        let _ = fs::remove_dir_all(data_root);
    }
}
