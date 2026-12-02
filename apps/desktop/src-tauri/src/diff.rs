//! What changed between two versions of a skill folder: the files added,
//! removed or changed, with a line-by-line view of text files. Used to show an
//! update before it is installed and to compare an old version in the trash
//! with the current one.

use crate::fs_ops::{is_internal_marker, is_link};
use serde::Serialize;
use sha2::{Digest, Sha256};
use similar::{ChangeTag, TextDiff};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// Text files larger than this are listed without their lines.
const MAX_TEXT_BYTES: usize = 256 * 1024;
/// Lines shown per file, so a large rewrite can't overwhelm the page.
const MAX_LINES: usize = 2000;
/// Lines shown in all; files past it are listed without their lines.
const MAX_TOTAL_LINES: usize = 10_000;
/// Time a line comparison may take before it settles for a rougher result.
const DIFF_TIMEOUT: Duration = Duration::from_millis(500);
/// Unchanged lines shown around each change.
const CONTEXT: usize = 3;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileChange {
    /// Path inside the skill folder, with `/` separators.
    pub path: String,
    /// added | removed | modified
    pub change: String,
    /// The line view; empty for a binary file.
    pub lines: Vec<DiffLine>,
    /// Some lines were left out (file too large, or past the line limit).
    pub truncated: bool,
    pub binary: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffLine {
    /// same | add | del | gap (unchanged lines left out)
    pub kind: String,
    pub text: String,
    /// 1-based line numbers in the old and new file.
    pub old: Option<usize>,
    pub new: Option<usize>,
}

/// The changes from `old` to `new`, SKILL.md first, then by path. Internal
/// marker files (where a skill came from, which copy a tool holds) are left out.
pub fn compare_dirs(old: &Path, new: &Path) -> Result<Vec<FileChange>, String> {
    let old_files = files_in(old)?;
    let new_files = files_in(new)?;
    let mut paths: Vec<&String> = old_files.keys().chain(new_files.keys()).collect();
    paths.sort_by(|left, right| (*left != "SKILL.md").cmp(&(*right != "SKILL.md")).then(left.cmp(right)));
    paths.dedup();

    let mut changes = Vec::new();
    let mut shown = 0;
    for path in paths {
        let before = old_files.get(path).map(read_file).transpose()?;
        let after = new_files.get(path).map(read_file).transpose()?;
        let change = match (&before, &after) {
            (Some(before), Some(after)) if before == after => continue,
            (Some(_), Some(_)) => "modified",
            (None, Some(_)) => "added",
            (Some(_), None) => "removed",
            (None, None) => continue,
        };
        let empty = Vec::new();
        let (before, after) = (before.as_ref().unwrap_or(&empty), after.as_ref().unwrap_or(&empty));
        let (Some(old_text), Some(new_text)) = (as_text(before), as_text(after)) else {
            changes.push(FileChange {
                path: path.clone(),
                change: change.to_string(),
                lines: Vec::new(),
                truncated: false,
                binary: true,
            });
            continue;
        };
        let too_large =
            old_text.len() > MAX_TEXT_BYTES || new_text.len() > MAX_TEXT_BYTES || shown >= MAX_TOTAL_LINES;
        let room = MAX_LINES.min(MAX_TOTAL_LINES.saturating_sub(shown));
        let (lines, cut) = if too_large { (Vec::new(), true) } else { line_diff(old_text, new_text, room) };
        shown += lines.len();
        changes.push(FileChange { path: path.clone(), change: change.to_string(), lines, truncated: cut, binary: false });
    }
    Ok(changes)
}

/// A hash of every file's path and content (markers left out), to tell
/// whether a folder changed since it was compared.
pub fn fingerprint(root: &Path) -> Result<String, String> {
    let mut hasher = Sha256::new();
    for (path, file) in files_in(root)? {
        hasher.update(path.as_bytes());
        hasher.update([0]);
        hasher.update(read_file(&file)?);
        hasher.update([0]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

/// Every file under `root` by its relative path. Links are not followed.
fn files_in(root: &Path) -> Result<BTreeMap<String, PathBuf>, String> {
    let mut files = BTreeMap::new();
    let mut pending = vec![(root.to_path_buf(), String::new())];
    while let Some((dir, prefix)) = pending.pop() {
        let entries = fs::read_dir(&dir).map_err(|error| format!("Could not read {}: {error}", dir.display()))?;
        for entry in entries {
            let entry = entry.map_err(|error| format!("Could not read {}: {error}", dir.display()))?;
            let name = entry.file_name().to_string_lossy().to_string();
            if is_link(&entry) || (prefix.is_empty() && (is_internal_marker(&name) || name == crate::trash::RECORD_FILE)) {
                continue;
            }
            let relative = if prefix.is_empty() { name } else { format!("{prefix}/{name}") };
            let path = entry.path();
            if path.is_dir() {
                pending.push((path, relative));
            } else {
                files.insert(relative, path);
            }
        }
    }
    Ok(files)
}

fn read_file(path: &PathBuf) -> Result<Vec<u8>, String> {
    fs::read(path).map_err(|error| format!("Could not read {}: {error}", path.display()))
}

fn as_text(bytes: &[u8]) -> Option<&str> {
    let text = std::str::from_utf8(bytes).ok()?;
    (!text.contains('\0')).then(|| text.strip_prefix('\u{feff}').unwrap_or(text))
}

/// At most `limit` lines; the flag says some were left out.
fn line_diff(old: &str, new: &str, limit: usize) -> (Vec<DiffLine>, bool) {
    let diff = TextDiff::configure().timeout(DIFF_TIMEOUT).diff_lines(old, new);
    let mut lines = Vec::new();
    for (index, group) in diff.grouped_ops(CONTEXT).iter().enumerate() {
        if index > 0 || group.first().is_some_and(|op| op.old_range().start > 0) {
            lines.push(DiffLine { kind: "gap".to_string(), text: String::new(), old: None, new: None });
        }
        for op in group {
            for change in diff.iter_changes(op) {
                if lines.len() >= limit {
                    return (lines, true);
                }
                let kind = match change.tag() {
                    ChangeTag::Equal => "same",
                    ChangeTag::Delete => "del",
                    ChangeTag::Insert => "add",
                };
                lines.push(DiffLine {
                    kind: kind.to_string(),
                    text: change.value().trim_end_matches(['\n', '\r']).to_string(),
                    old: change.old_index().map(|line| line + 1),
                    new: change.new_index().map(|line| line + 1),
                });
            }
        }
    }
    (lines, false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fs_ops::{test_temp_dir, SOURCE_MARKER_FILE};

    fn write(root: &Path, path: &str, contents: &[u8]) {
        let file = root.join(path);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, contents).unwrap();
    }

    #[test]
    fn lists_added_removed_and_changed_files_with_their_lines() {
        let old = test_temp_dir("diff-old");
        let new = test_temp_dir("diff-new");
        let body: String = (1..=20).map(|line| format!("line {line}\n")).collect();
        write(&old, "SKILL.md", body.as_bytes());
        write(&new, "SKILL.md", body.replace("line 10\n", "line ten\n").as_bytes());
        write(&old, "scripts/old.py", b"print('old')\n");
        write(&new, "scripts/new.py", b"print('new')\n");
        write(&old, "same.md", b"same\n");
        write(&new, "same.md", b"same\n");
        write(&old, "logo.png", &[0, 1, 2]);
        write(&new, "logo.png", &[0, 1, 3]);
        write(&old, SOURCE_MARKER_FILE, b"{}");

        let changes = compare_dirs(&old, &new).unwrap();
        let summary: Vec<(&str, &str)> =
            changes.iter().map(|change| (change.path.as_str(), change.change.as_str())).collect();
        assert_eq!(
            summary,
            [("SKILL.md", "modified"), ("logo.png", "modified"), ("scripts/new.py", "added"), ("scripts/old.py", "removed")]
        );

        let skill = &changes[0];
        let changed: Vec<(&str, &str)> = skill
            .lines
            .iter()
            .filter(|line| line.kind != "same")
            .map(|line| (line.kind.as_str(), line.text.as_str()))
            .collect();
        assert_eq!(changed, [("gap", ""), ("del", "line 10"), ("add", "line ten")]);
        assert_eq!(skill.lines.iter().filter(|line| line.kind == "same").count(), 6, "three lines either side");
        assert_eq!(skill.lines.iter().find(|line| line.kind == "add").unwrap().new, Some(10));
        assert!(changes[1].binary && changes[1].lines.is_empty());
        assert_eq!(changes[2].lines[0].kind, "add");

        let _ = fs::remove_dir_all(old);
        let _ = fs::remove_dir_all(new);
    }

    #[test]
    fn stops_showing_lines_once_enough_are_shown() {
        let old = test_temp_dir("diff-many-old");
        let new = test_temp_dir("diff-many-new");
        let lines = |tag: &str| -> String { (0..MAX_LINES).map(|line| format!("{tag} {line}\n")).collect() };
        let files = MAX_TOTAL_LINES / MAX_LINES + 1;
        for index in 0..files {
            write(&old, &format!("f{index}.md"), lines("old").as_bytes());
            write(&new, &format!("f{index}.md"), lines("new").as_bytes());
        }

        let changes = compare_dirs(&old, &new).unwrap();
        assert_eq!(changes.len(), files);
        assert!(changes.iter().map(|change| change.lines.len()).sum::<usize>() <= MAX_TOTAL_LINES);
        let last = changes.last().unwrap();
        assert!(last.lines.is_empty() && last.truncated, "still listed, without lines");
        let _ = fs::remove_dir_all(old);
        let _ = fs::remove_dir_all(new);
    }
}
