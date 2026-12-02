//! The public skill directory at skills.sh: its leaderboards, search, a
//! skill's files and the security audits skills.sh shows for it. Installing
//! goes through the GitHub importer (`github::import_named_skills`), so a skill
//! added from here is an ordinary GitHub skill (updates, tool versions and
//! compatibility checks work as usual) and nothing depends on skills.sh later.
//!
//! skills.sh's documented `/api/v1` needs a Vercel token. These are the
//! anonymous endpoints its own CLI and other skill managers call:
//! `/api/search`, `/api/download/<owner>/<repo>/<skill>` and
//! `/api/v1/skills/audit/<owner>/<repo>/<skill>`. The leaderboards have no
//! JSON endpoint; they are read from the data embedded in the pages.
//!
//! Requests only go to `https://www.skills.sh`, built from validated parts.
//! Responses are kept in memory for a few minutes (skills.sh limits requests
//! per IP and asks clients to cache). Errors start with a `market:` code the
//! UI turns into its own text.

use crate::github::{self, BatchImportResult, NamedSkill};
use serde::{Deserialize, Serialize};
use std::io::Read;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// skills.sh redirects its pages here; the API answers on both.
const BASE: &str = "https://www.skills.sh";
const SEARCH_LIMIT: usize = 50;
const CACHE_TTL: Duration = Duration::from_secs(5 * 60);
const CACHE_ENTRIES: usize = 32;
/// Bigger answers (a skill with large assets) are not kept.
const CACHE_MAX_BYTES: usize = 2 * 1024 * 1024;
const MAX_RESPONSE_BYTES: u64 = 20 * 1024 * 1024;

const OFFLINE: &str = "market:offline";
const RATE_LIMITED: &str = "market:rate-limited";
const UNAVAILABLE: &str = "market:unavailable";
const NOT_FOUND: &str = "market:not-found";
/// The leaderboard page no longer carries data we can read (search still works).
const BOARD_UNREADABLE: &str = "market:board-unreadable";

static CACHE: Mutex<Vec<(String, Instant, String)>> = Mutex::new(Vec::new());

/// A skill listed on skills.sh whose source is a GitHub repository.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketSkill {
    /// `owner/repo/skillId`, skills.sh's id.
    pub id: String,
    /// `owner/repo` on GitHub.
    pub source: String,
    pub skill_id: String,
    pub name: String,
    /// All-time installs; on the trending board, recent installs (skills.sh
    /// labels the window both "24h" and "this week").
    pub installs: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketFile {
    pub path: String,
    /// A file an agent could run (see `compat::SCRIPT_EXTENSIONS`).
    pub script: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketPreview {
    /// SKILL.md as published, when the skill has one.
    pub skill_md: Option<String>,
    pub files: Vec<MarketFile>,
}

/// One scanner's verdict as skills.sh shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketAudit {
    pub provider: String,
    /// "pass", "warn" or "fail".
    pub status: String,
    pub summary: String,
    /// E.g. "SAFE", "LOW", "MEDIUM", "HIGH", "CRITICAL" (not every scanner gives one).
    pub risk_level: Option<String>,
    pub audited_at: Option<String>,
}

/// A skill picked in the UI to install.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketItem {
    pub source: String,
    pub skill_id: String,
    pub name: String,
}

/// "all" (by all-time installs) or "trending" (by recent installs).
pub fn leaderboard(board: String) -> Result<Vec<MarketSkill>, String> {
    let path = match board.as_str() {
        "all" => "/",
        "trending" => "/trending",
        _ => return Err(format!("Unknown leaderboard: {board}")),
    };
    let html = get(&format!("{BASE}{path}"))?.ok_or_else(|| coded(UNAVAILABLE, "the leaderboard page is gone"))?;
    let skills = parse_leaderboard(&html);
    if skills.is_empty() {
        return Err(coded(BOARD_UNREADABLE, "no skills found in the page data"));
    }
    Ok(skills)
}

pub fn search(query: String) -> Result<Vec<MarketSkill>, String> {
    let query = query.trim();
    // skills.sh answers 400 below two characters.
    if query.chars().count() < 2 {
        return Ok(Vec::new());
    }
    let url = format!("{BASE}/api/search?q={}&limit={SEARCH_LIMIT}", encode(query));
    let body = get(&url)?.ok_or_else(|| coded(UNAVAILABLE, "search is gone"))?;
    let json: serde_json::Value = serde_json::from_str(&body).map_err(|error| coded(UNAVAILABLE, &error.to_string()))?;
    Ok(skills_in(json.get("skills").and_then(|value| value.as_array()).map(Vec::as_slice).unwrap_or(&[])))
}

/// The skill's files as skills.sh serves them, with SKILL.md's text.
pub fn preview(source: String, skill_id: String) -> Result<MarketPreview, String> {
    let url = format!("{BASE}/api/download/{}", skill_path(&source, &skill_id)?);
    let body = get(&url)?.ok_or_else(|| coded(NOT_FOUND, &format!("{source}/{skill_id}")))?;
    let json: serde_json::Value = serde_json::from_str(&body).map_err(|error| coded(UNAVAILABLE, &error.to_string()))?;
    Ok(parse_preview(&json))
}

/// The scanners' verdicts; empty when skills.sh has none for the skill (yet).
pub fn audits(source: String, skill_id: String) -> Result<Vec<MarketAudit>, String> {
    let url = format!("{BASE}/api/v1/skills/audit/{}", skill_path(&source, &skill_id)?);
    let Some(body) = get(&url)? else {
        return Ok(Vec::new());
    };
    let json: serde_json::Value = serde_json::from_str(&body).map_err(|error| coded(UNAVAILABLE, &error.to_string()))?;
    Ok(parse_audits(&json))
}

/// Install the picked skills from their GitHub repositories.
pub fn import(items: Vec<MarketItem>) -> Result<BatchImportResult, String> {
    let mut named = Vec::new();
    let mut invalid = Vec::new();
    for item in items {
        match github_repo(&item.source) {
            Some((owner, repo)) => named.push(NamedSkill { owner, repo, name: item.name, folder: item.skill_id }),
            None => invalid.push(github::FailedImport {
                url: item.source.clone(),
                error: format!("{} is not a GitHub repository.", item.source),
            }),
        }
    }
    let mut result = github::import_named_skills(named)?;
    result.failed.extend(invalid);
    Ok(result)
}

/// `owner/repo/skillId` with each part checked and encoded for a URL path.
fn skill_path(source: &str, skill_id: &str) -> Result<String, String> {
    let (owner, repo) = github_repo(source).ok_or_else(|| format!("{source} is not a GitHub repository."))?;
    if !safe_skill_id(skill_id) {
        return Err(format!("Invalid skill id: {skill_id}"));
    }
    Ok(format!("{owner}/{repo}/{}", encode(skill_id)))
}

/// Owner and repository of an `owner/repo` source. Sources that are a domain
/// (skills served from a website rather than GitHub) give `None`.
fn github_repo(source: &str) -> Option<(String, String)> {
    let (owner, repo) = source.split_once('/')?;
    if repo.contains('/') {
        return None;
    }
    let parsed = github::parse_github_url(&format!("https://github.com/{owner}/{repo}")).ok()?;
    Some((parsed.owner, parsed.repo))
}

fn safe_skill_id(skill_id: &str) -> bool {
    !skill_id.is_empty()
        && skill_id != "."
        && skill_id != ".."
        && !skill_id.chars().any(|character| matches!(character, '/' | '\\') || character.is_control())
}

fn market_skill(value: &serde_json::Value) -> Option<MarketSkill> {
    let source = value.get("source")?.as_str()?;
    let skill_id = value.get("skillId")?.as_str()?;
    if !safe_skill_id(skill_id) {
        return None;
    }
    let (owner, repo) = github_repo(source)?;
    let name = value
        .get("name")
        .and_then(|name| name.as_str())
        .filter(|name| !name.trim().is_empty())
        .unwrap_or(skill_id);
    Some(MarketSkill {
        id: format!("{owner}/{repo}/{skill_id}"),
        source: format!("{owner}/{repo}"),
        skill_id: skill_id.to_string(),
        name: name.to_string(),
        installs: value.get("installs").and_then(|installs| installs.as_u64()).unwrap_or(0),
    })
}

/// The GitHub-hosted skills in a list, first occurrence of each, in order.
fn skills_in(values: &[serde_json::Value]) -> Vec<MarketSkill> {
    let mut skills: Vec<MarketSkill> = Vec::new();
    for skill in values.iter().filter_map(market_skill) {
        if !skills.iter().any(|known| known.id == skill.id) {
            skills.push(skill);
        }
    }
    skills
}

/// The ranked skills in a leaderboard page. Next.js streams the page data
/// inside JavaScript strings, so its quotes arrive escaped (`{\"source\":…}`);
/// an unescaped copy is read too in case the page embeds plain JSON.
fn parse_leaderboard(html: &str) -> Vec<MarketSkill> {
    for (marker, escaped) in [(r#"{\"source\":\""#, true), (r#"{"source":""#, false)] {
        let mut values = Vec::new();
        let mut rest = html;
        while let Some(start) = rest.find(marker) {
            let tail = &rest[start..];
            // Entries hold arrays but no nested objects.
            let Some(end) = tail.find('}') else {
                break;
            };
            let raw = &tail[..=end];
            let json = if escaped { unescape_js(raw) } else { raw.to_string() };
            if let Ok(value) = serde_json::from_str::<serde_json::Value>(&json) {
                values.push(value);
            }
            rest = &tail[end + 1..];
        }
        let skills = skills_in(&values);
        if !skills.is_empty() {
            return skills;
        }
    }
    Vec::new()
}

/// Undo one level of JavaScript string escaping (`\"` and `\\`).
fn unescape_js(raw: &str) -> String {
    let mut output = String::with_capacity(raw.len());
    let mut characters = raw.chars();
    while let Some(character) = characters.next() {
        if character == '\\' {
            if let Some(next) = characters.next() {
                output.push(next);
            }
        } else {
            output.push(character);
        }
    }
    output
}

fn parse_preview(json: &serde_json::Value) -> MarketPreview {
    let mut skill_md = None;
    let mut files = Vec::new();
    for file in json.get("files").and_then(|files| files.as_array()).map(Vec::as_slice).unwrap_or(&[]) {
        let Some(path) = file.get("path").and_then(|path| path.as_str()) else {
            continue;
        };
        if path == "SKILL.md" {
            skill_md = file.get("contents").and_then(|contents| contents.as_str()).map(str::to_string);
        }
        let extension = path.rsplit_once('.').map(|(_, extension)| extension.to_ascii_lowercase()).unwrap_or_default();
        files.push(MarketFile {
            path: path.to_string(),
            script: crate::compat::SCRIPT_EXTENSIONS.contains(&extension.as_str()),
        });
    }
    files.sort_by(|left, right| (left.path != "SKILL.md", &left.path).cmp(&(right.path != "SKILL.md", &right.path)));
    MarketPreview { skill_md, files }
}

/// Every verdict is kept, even one missing its scanner or status: an
/// unreadable verdict must not look like no verdict.
fn parse_audits(json: &serde_json::Value) -> Vec<MarketAudit> {
    let text = |value: &serde_json::Value, key: &str| value.get(key).and_then(|text| text.as_str()).map(str::to_string);
    json.get("audits")
        .and_then(|audits| audits.as_array())
        .map(Vec::as_slice)
        .unwrap_or(&[])
        .iter()
        .filter(|audit| audit.is_object())
        .map(|audit| MarketAudit {
            provider: text(audit, "provider").unwrap_or_default(),
            status: text(audit, "status").unwrap_or_default().to_lowercase(),
            summary: text(audit, "summary").unwrap_or_default(),
            risk_level: text(audit, "riskLevel").map(|level| level.to_uppercase()),
            audited_at: text(audit, "auditedAt"),
        })
        .collect()
}

/// GET a skills.sh URL as text; `None` for 404. Fresh answers come from memory.
fn get(url: &str) -> Result<Option<String>, String> {
    if let Some(body) = cached(url) {
        return Ok(Some(body));
    }
    let connector = native_tls::TlsConnector::new().map_err(|error| format!("Could not initialize TLS: {error}"))?;
    let agent = ureq::AgentBuilder::new()
        .redirects(3)
        .timeout(Duration::from_secs(30))
        .tls_connector(Arc::new(connector))
        .build();
    let response = match agent.get(url).set("User-Agent", github::USER_AGENT).call() {
        Ok(response) => response,
        Err(ureq::Error::Status(404, _)) => return Ok(None),
        Err(ureq::Error::Status(429, _)) => return Err(coded(RATE_LIMITED, "HTTP 429")),
        Err(ureq::Error::Status(code, _)) => return Err(coded(UNAVAILABLE, &format!("HTTP {code}"))),
        Err(ureq::Error::Transport(transport)) => return Err(coded(OFFLINE, &transport.to_string())),
    };
    let mut body = String::new();
    response
        .into_reader()
        .take(MAX_RESPONSE_BYTES)
        .read_to_string(&mut body)
        .map_err(|error| coded(OFFLINE, &error.to_string()))?;
    remember(url, &body);
    Ok(Some(body))
}

fn cached(url: &str) -> Option<String> {
    let cache = CACHE.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    cache
        .iter()
        .find(|(key, at, _)| key == url && at.elapsed() < CACHE_TTL)
        .map(|(_, _, body)| body.clone())
}

fn remember(url: &str, body: &str) {
    if body.len() > CACHE_MAX_BYTES {
        return;
    }
    let mut cache = CACHE.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    cache.retain(|(key, at, _)| key != url && at.elapsed() < CACHE_TTL);
    if cache.len() >= CACHE_ENTRIES {
        cache.remove(0);
    }
    cache.push((url.to_string(), Instant::now(), body.to_string()));
}

fn coded(code: &str, detail: &str) -> String {
    format!("{code} {detail}")
}

/// Percent-encode everything but unreserved characters.
fn encode(value: &str) -> String {
    value
        .bytes()
        .map(|byte| match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (byte as char).to_string(),
            _ => format!("%{byte:02X}"),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_the_ranked_skills_from_a_leaderboard_page() {
        let html = concat!(
            r#"<script>self.__next_f.push([1,"5:[\"$\",\"div\",null,{\"children\":[{\"source\":\"vercel-labs/skills\",\"skillId\":\"find-skills\","#,
            r#"\"name\":\"find-skills\",\"installs\":4633367,\"weeklyInstalls\":[110524,121189],\"isOfficial\":true},"#,
            r#"{\"source\":\"open.feishu.cn\",\"skillId\":\"lark-event\",\"name\":\"lark-event\",\"installs\":953348},"#,
            r#"{\"source\":\"anthropics/skills\",\"skillId\":\"pdf\",\"name\":\"pdf \\\"tools\\\"\",\"installs\":241954},"#,
            r#"{\"source\":\"vercel-labs/skills\",\"skillId\":\"find-skills\",\"name\":\"find-skills\",\"installs\":1}]}]"])</script>"#,
        );
        let skills = parse_leaderboard(html);
        assert_eq!(
            skills,
            vec![
                MarketSkill {
                    id: "vercel-labs/skills/find-skills".to_string(),
                    source: "vercel-labs/skills".to_string(),
                    skill_id: "find-skills".to_string(),
                    name: "find-skills".to_string(),
                    installs: 4633367,
                },
                MarketSkill {
                    id: "anthropics/skills/pdf".to_string(),
                    source: "anthropics/skills".to_string(),
                    skill_id: "pdf".to_string(),
                    name: "pdf \"tools\"".to_string(),
                    installs: 241954,
                },
            ],
            "domain sources and repeats are left out"
        );

        let plain = r#"<script id="__NEXT_DATA__">{"props":{"initialSkills":[{"source":"antfu/skills","skillId":"vite","name":"vite","installs":152}]}}</script>"#;
        assert_eq!(parse_leaderboard(plain)[0].id, "antfu/skills/vite");
        assert!(parse_leaderboard("<html>redesigned</html>").is_empty());
    }

    #[test]
    fn keeps_github_skills_from_search_results() {
        let skills = skills_in(&[
            json!({"id":"anthropics/skills/pdf","source":"anthropics/skills","skillId":"pdf","name":"pdf","installs":241954}),
            json!({"source":"open.feishu.cn","skillId":"lark-event","name":"lark-event","installs":9}),
            json!({"source":"a/b/c","skillId":"x","name":"x"}),
            json!({"source":"owner/repo","skillId":"../escape","name":"x"}),
            json!({"source":"owner/repo","skillId":"no-name","name":""}),
        ]);
        let ids: Vec<&str> = skills.iter().map(|skill| skill.id.as_str()).collect();
        assert_eq!(ids, vec!["anthropics/skills/pdf", "owner/repo/no-name"]);
        assert_eq!(skills[1].name, "no-name");
        assert_eq!(skills[1].installs, 0);
    }

    #[test]
    fn builds_request_paths_only_from_valid_parts() {
        assert_eq!(skill_path("anthropics/skills", "pdf").unwrap(), "anthropics/skills/pdf");
        assert_eq!(skill_path("o/r", "a b").unwrap(), "o/r/a%20b");
        assert!(skill_path("open.feishu.cn", "x").is_err());
        assert!(skill_path("o/r", "..").is_err());
        assert!(skill_path("o/r", "a/b").is_err());
        assert!(skill_path("../r", "x").is_err());
        assert_eq!(encode("code review"), "code%20review");
        assert_eq!(encode("代码"), "%E4%BB%A3%E7%A0%81");
    }

    #[test]
    fn lists_files_with_skill_md_first_and_scripts_marked() {
        let preview = parse_preview(&json!({
            "files": [
                {"path": "scripts/fill.py", "contents": "print(1)"},
                {"path": "FORMS.md", "contents": "forms"},
                {"path": "SKILL.md", "contents": "---\nname: pdf\n---\nBody"},
                {"path": "bin/run.CMD", "contents": "@echo off"}
            ],
            "hash": "x"
        }));
        assert_eq!(preview.skill_md.as_deref(), Some("---\nname: pdf\n---\nBody"));
        let files: Vec<(&str, bool)> = preview.files.iter().map(|file| (file.path.as_str(), file.script)).collect();
        assert_eq!(files, vec![("SKILL.md", false), ("FORMS.md", false), ("bin/run.CMD", true), ("scripts/fill.py", true)]);
    }

    #[test]
    fn reads_audits_as_skills_sh_reports_them() {
        let audits = parse_audits(&json!({
            "id": "vercel-labs/skills/find-skills",
            "audits": [
                {"provider":"Gen Agent Trust Hub","status":"pass","summary":"Fine.","auditedAt":"2026-09-15T08:00:05.922Z","riskLevel":"SAFE"},
                {"provider":"Snyk","status":"WARN","summary":"Risk: MEDIUM · 1 issue","riskLevel":"medium"},
                {"provider":"Socket","status":"pass","summary":"No alerts"},
                {"status":"fail"},
                {"provider":"Pending scanner"},
                "not an audit"
            ]
        }));
        assert_eq!(audits.len(), 5, "verdicts missing a scanner or status are kept");
        assert_eq!(audits[1].status, "warn");
        assert_eq!(audits[1].risk_level.as_deref(), Some("MEDIUM"));
        assert_eq!(audits[2].risk_level, None);
        assert_eq!((audits[3].provider.as_str(), audits[3].status.as_str()), ("", "fail"));
        assert_eq!(audits[4].status, "");
        assert!(parse_audits(&json!({})).is_empty());
    }

    #[test]
    fn rejects_sources_that_are_not_github_repositories() {
        let result = import(vec![MarketItem {
            source: "open.feishu.cn".to_string(),
            skill_id: "lark-event".to_string(),
            name: "lark-event".to_string(),
        }])
        .unwrap();
        assert!(result.imported.is_empty());
        assert_eq!(result.failed.len(), 1);
    }

    // Run manually with `cargo test -- --ignored`.
    #[test]
    #[ignore = "hits skills.sh"]
    fn live_reads_skills_sh() {
        let all = leaderboard("all".to_string()).unwrap();
        assert!(all.len() > 100, "{}", all.len());
        assert!(!leaderboard("trending".to_string()).unwrap().is_empty());

        let found = search("pdf".to_string()).unwrap();
        let pdf = found.iter().find(|skill| skill.id == "anthropics/skills/pdf").expect("anthropics pdf");
        assert!(pdf.installs > 1000);

        let preview = preview(pdf.source.clone(), pdf.skill_id.clone()).unwrap();
        assert!(preview.skill_md.unwrap().contains("name: pdf"));
        assert!(preview.files.iter().any(|file| file.script));

        assert!(!audits("vercel-labs/skills".to_string(), "find-skills".to_string()).unwrap().is_empty());
        assert!(audits("anthropics/skills".to_string(), "no-such-skill-xyz".to_string()).unwrap().is_empty());
    }
}
