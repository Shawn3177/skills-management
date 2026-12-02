//! Skill sets: named groups of shared-library skills the user switches on or
//! off in a tool together ("frontend", "writing"). A set only lists skills;
//! switching a set on or off goes through the usual per-skill toggle.
//!
//! `<data root>/skill-sets.json`: `[{ "id", "name", "skills": ["<library folder>", …] }]`.
//! Members are library folder names: renaming a skill only rewrites its
//! SKILL.md, so the folder (and the set) stays put. A member removed from the
//! library is ignored on screen and dropped the next time the set is saved.
//! A file that can't be read is reported, never replaced.

use crate::fs_ops::{default_data_root, read_json_store, update_json_store};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const SETS_FILE: &str = "skill-sets.json";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillSet {
    pub id: String,
    pub name: String,
    /// Library folder names.
    pub skills: Vec<String>,
}

pub fn list_skill_sets() -> Result<Vec<SkillSet>, String> {
    read_json_store(&sets_path(&default_data_root()?))
}

/// Create a set (`id` None) or replace an existing one's name and members.
pub fn save_skill_set(id: Option<String>, name: String, skills: Vec<String>) -> Result<SkillSet, String> {
    save_with_root(&default_data_root()?, id, &name, skills)
}

pub fn delete_skill_set(id: String) -> Result<(), String> {
    delete_with_root(&default_data_root()?, &id)
}

fn sets_path(data_root: &Path) -> PathBuf {
    data_root.join(SETS_FILE)
}

fn delete_with_root(data_root: &Path, id: &str) -> Result<(), String> {
    update_json_store(&sets_path(data_root), |sets: &mut Vec<SkillSet>| {
        sets.retain(|set| set.id != id);
        Ok(())
    })
}

fn save_with_root(data_root: &Path, id: Option<String>, name: &str, skills: Vec<String>) -> Result<SkillSet, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("Give the set a name.".to_string());
    }
    let mut members: Vec<String> = Vec::new();
    for skill in skills {
        if skill.is_empty() || skill == "." || skill == ".." || skill.contains(['/', '\\', ':']) {
            return Err(format!("'{skill}' is not a skill folder name."));
        }
        if !members.iter().any(|known| known.eq_ignore_ascii_case(&skill)) {
            members.push(skill);
        }
    }
    if members.is_empty() {
        return Err("Pick at least one skill for the set.".to_string());
    }

    update_json_store(&sets_path(data_root), |sets: &mut Vec<SkillSet>| {
        if sets.iter().any(|set| Some(&set.id) != id.as_ref() && set.name.eq_ignore_ascii_case(name)) {
            return Err(format!("A set named '{name}' already exists."));
        }
        match id {
            Some(id) => {
                let set = sets
                    .iter_mut()
                    .find(|set| set.id == id)
                    .ok_or_else(|| "That set no longer exists.".to_string())?;
                set.name = name.to_string();
                set.skills = members;
                Ok(set.clone())
            }
            None => {
                let set = SkillSet { id: new_id(sets), name: name.to_string(), skills: members };
                sets.push(set.clone());
                Ok(set)
            }
        }
    })
}

fn new_id(sets: &[SkillSet]) -> String {
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map(|time| time.as_millis()).unwrap_or_default();
    let mut id = format!("set-{stamp}");
    let mut suffix = 2;
    while sets.iter().any(|set| set.id == id) {
        id = format!("set-{stamp}-{suffix}");
        suffix += 1;
    }
    id
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fs_ops::test_temp_dir as unique_temp_dir;
    use std::fs;

    fn names(skills: &[&str]) -> Vec<String> {
        skills.iter().map(|skill| skill.to_string()).collect()
    }

    fn load(data_root: &Path) -> Vec<SkillSet> {
        read_json_store(&sets_path(data_root)).unwrap()
    }

    #[test]
    fn creates_renames_and_deletes_sets() {
        let data_root = unique_temp_dir("sets-crud");
        let frontend = save_with_root(&data_root, None, "  Frontend ", names(&["react", "css", "React"])).unwrap();
        assert_eq!(frontend.name, "Frontend");
        assert_eq!(frontend.skills, ["react", "css"], "trimmed and de-duplicated, order kept");
        let writing = save_with_root(&data_root, None, "Writing", names(&["docs"])).unwrap();
        assert_ne!(frontend.id, writing.id);

        let renamed = save_with_root(&data_root, Some(frontend.id.clone()), "Web", names(&["css"])).unwrap();
        assert_eq!(renamed.id, frontend.id);
        assert_eq!(load(&data_root), [renamed.clone(), writing.clone()]);

        delete_with_root(&data_root, &writing.id).unwrap();
        delete_with_root(&data_root, "set-unknown").unwrap();
        assert_eq!(load(&data_root), [renamed]);
        assert!(!data_root.join(format!("{SETS_FILE}.partial")).exists());
        let _ = fs::remove_dir_all(&data_root);
    }

    #[test]
    fn refuses_unnamed_empty_duplicate_or_unsafe_sets() {
        let data_root = unique_temp_dir("sets-invalid");
        let first = save_with_root(&data_root, None, "Frontend", names(&["react"])).unwrap();
        assert!(save_with_root(&data_root, None, "  ", names(&["react"])).is_err());
        assert!(save_with_root(&data_root, None, "Docs", Vec::new()).is_err());
        assert!(save_with_root(&data_root, None, "frontend", names(&["css"])).unwrap_err().contains("already exists"));
        assert!(save_with_root(&data_root, None, "Bad", names(&["../react"])).is_err());
        assert!(save_with_root(&data_root, Some("set-gone".to_string()), "Gone", names(&["react"])).is_err());
        // Keeping its own name while editing is fine.
        assert!(save_with_root(&data_root, Some(first.id), "Frontend", names(&["react", "css"])).is_ok());
        assert_eq!(load(&data_root).len(), 1);
        let _ = fs::remove_dir_all(&data_root);
    }

    #[test]
    fn never_replaces_a_sets_file_it_cannot_read() {
        let data_root = unique_temp_dir("sets-corrupt");
        fs::create_dir_all(&data_root).unwrap();
        let broken = "[{ \"id\": \"set-1\", \"name\": \"Daily\", \"skills\": [\"docs\"] },]";
        fs::write(sets_path(&data_root), broken).unwrap();

        assert!(read_json_store::<Vec<SkillSet>>(&sets_path(&data_root)).is_err());
        assert!(save_with_root(&data_root, None, "Writing", names(&["docs"])).is_err());
        assert!(delete_with_root(&data_root, "set-1").is_err());
        assert_eq!(fs::read_to_string(sets_path(&data_root)).unwrap(), broken);
        let _ = fs::remove_dir_all(&data_root);
    }
}
