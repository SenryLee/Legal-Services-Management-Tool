//! External folders are read-only. Their index, scope and revisions belong to the workspace.
use crate::{
    drafting::{metadata_for_new_docx, TemplateMetadata},
    workspace::{safe_join_relative, stringify, write_json},
    AppResult,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};
use walkdir::WalkDir;

static LOCK: Mutex<()> = Mutex::new(());

#[derive(Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Library {
    id: String,
    path: PathBuf,
    name: String,
    enabled: bool,
    preferred: bool,
    // Empty, project:<record id>, or client:<record id>.
    scope: String,
    offline: bool,
    errors: Vec<String>,
    files: Vec<Entry>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    relative: String,
    version: String,
    revision: u32,
    metadata: TemplateMetadata,
    #[serde(default)]
    modified: u128,
    #[serde(default)]
    size: u64,
    #[serde(default)]
    missing: bool,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
pub enum Change {
    Add {
        path: PathBuf,
    },
    Remove {
        id: String,
    },
    Update {
        id: String,
        enabled: bool,
        preferred: bool,
        scope: String,
    },
    Relocate {
        id: String,
        path: PathBuf,
    },
    Refresh,
}

fn load(path: &Path) -> AppResult<Vec<Library>> {
    match fs::read(path) {
        Ok(bytes) => {
            serde_json::from_slice(&bytes).map_err(|_| "模板库登记文件损坏，已保留原件。".into())
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(vec![]),
        Err(e) => Err(e.to_string()),
    }
}

pub(crate) fn hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn scan(lib: &mut Library, force: bool) {
    lib.errors.clear();
    lib.offline = !lib.path.is_dir()
        || lib.path.canonicalize().ok().as_ref() != Some(&lib.path)
        || fs::read_dir(&lib.path).is_err();
    if lib.offline || !lib.enabled {
        return;
    }
    let mut old: HashMap<_, _> = std::mem::take(&mut lib.files)
        .into_iter()
        .map(|e| (e.relative.clone(), e))
        .collect();
    let mut fresh = Vec::new();
    let mut added = Vec::new();
    let mut seen = HashSet::new();
    for entry in WalkDir::new(&lib.path)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| e.depth() == 0 || !e.file_name().to_string_lossy().starts_with('.'))
    {
        let file = match entry {
            Ok(v) => v,
            Err(e) => {
                lib.errors.push(e.to_string());
                continue;
            }
        };
        let path = file.path();
        if !file.file_type().is_file()
            || file.file_name().to_string_lossy().starts_with("~$")
            || !path
                .extension()
                .is_some_and(|s| s.eq_ignore_ascii_case("docx"))
        {
            continue;
        }
        let relative = path
            .strip_prefix(&lib.path)
            .unwrap()
            .to_string_lossy()
            .to_string();
        seen.insert(relative.clone());
        let Ok(stat) = file.metadata() else {
            lib.errors.push(relative);
            continue;
        };
        let modified = stat
            .modified()
            .ok()
            .and_then(|v| v.duration_since(std::time::UNIX_EPOCH).ok())
            .map_or(0, |v| v.as_nanos());
        let size = stat.len();
        if !force
            && modified != 0
            && old
                .get(&relative)
                .is_some_and(|v| !v.missing && v.modified == modified && v.size == size)
        {
            fresh.push(old.remove(&relative).unwrap());
            continue;
        }
        let Ok(bytes) = fs::read(path) else {
            lib.errors.push(relative);
            continue;
        };
        let version = hash(&bytes);
        let Some(metadata) = metadata_for_new_docx(path, crate::ai::agent::new_session_id()) else {
            lib.errors.push(relative);
            continue;
        };
        let mut item = Entry {
            relative,
            version,
            revision: 1,
            metadata,
            modified,
            size,
            missing: false,
        };
        if let Some(prev) = old.remove(&item.relative) {
            item.metadata.id = prev.metadata.id;
            item.metadata.created_at = prev.metadata.created_at;
            item.revision = prev.revision + u32::from(prev.version != item.version);
            fresh.push(item);
        } else {
            added.push(item)
        }
    }
    let mut counts = HashMap::new();
    for e in &added {
        *counts.entry(e.version.clone()).or_insert(0) += 1;
    }
    for mut item in added {
        let matches: Vec<_> = old
            .values()
            .filter(|v| v.version == item.version && !seen.contains(&v.relative))
            .collect();
        if matches.len() == 1
            && counts[&item.version] == 1
            && !fresh.iter().any(|v| v.version == item.version)
        {
            let prev = matches[0];
            item.metadata.id = prev.metadata.id.clone();
            item.metadata.created_at = prev.metadata.created_at.clone();
            item.revision = prev.revision;
            let name = prev.relative.clone();
            old.remove(&name);
        }
        fresh.push(item)
    }
    for mut prev in old.into_values() {
        prev.missing = true;
        fresh.push(prev)
    }
    fresh.sort_by(|a, b| a.relative.cmp(&b.relative));
    lib.files = fresh;
}

fn register(root: &Path, change: Option<Change>) -> AppResult<Vec<Library>> {
    let _lock = LOCK.lock().map_err(stringify)?;
    let path = safe_join_relative(root, ".legalbiz/template-libraries.json")?;
    let mut libs = load(&path)?;
    let before = serde_json::to_vec(&libs).map_err(stringify)?;
    let force = change.is_some();
    let validate = |p: &Path, skip: &str| -> AppResult<PathBuf> {
        let p = p.canonicalize().map_err(stringify)?;
        if !p.is_dir()
            || p.starts_with(root.join(".legalbiz"))
            || libs
                .iter()
                .any(|l| l.id != skip && (p.starts_with(&l.path) || l.path.starts_with(&p)))
        {
            return Err(
                "请选择独立的模板文件夹，不能与已登记目录重叠或位于工作区管理目录中。".into(),
            );
        }
        Ok(p)
    };
    match change {
        Some(Change::Add { path }) => {
            let p = validate(&path, "")?;
            libs.push(Library {
                id: crate::ai::agent::new_session_id(),
                name: p.file_name().unwrap_or_default().to_string_lossy().into(),
                path: p,
                enabled: true,
                ..Default::default()
            })
        }
        Some(Change::Remove { id }) => libs.retain(|l| l.id != id),
        Some(Change::Update {
            id,
            enabled,
            preferred,
            scope,
        }) => {
            let lib = libs.iter_mut().find(|l| l.id == id).ok_or("模板库已移除")?;
            lib.enabled = enabled;
            lib.preferred = preferred;
            lib.scope = scope;
        }
        Some(Change::Relocate { id, path }) => {
            let p = validate(&path, &id)?;
            let lib = libs.iter_mut().find(|l| l.id == id).ok_or("模板库已移除")?;
            lib.name = p.file_name().unwrap_or_default().to_string_lossy().into();
            lib.path = p;
        }
        _ => {}
    }
    for l in &mut libs {
        scan(l, force)
    }
    if before != serde_json::to_vec(&libs).map_err(stringify)? {
        write_json(&path, &libs)?
    }
    Ok(libs)
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Rule {
    kind: String,
    version: String,
    purpose: String,
    preferred: Option<bool>,
    disabled: Option<bool>,
    cause: Option<String>,
    party: Option<String>,
    stage: Option<String>,
    role: Option<String>,
    subject: Option<String>,
    aid: Option<String>,
}

#[tauri::command]
pub fn template_rules(
    workspace_path: String,
    id: Option<String>,
    rule: Option<Rule>,
) -> AppResult<HashMap<String, Rule>> {
    let root = crate::normalize_workspace_path_public(&workspace_path)?;
    let _lock = LOCK.lock().map_err(stringify)?;
    let path = safe_join_relative(&root, ".legalbiz/template-rules.json")?;
    let mut rules: HashMap<String, Rule> = match fs::read(&path) {
        Ok(data) => {
            serde_json::from_slice(&data).map_err(|_| "模板规则文件损坏，请核对后再试。")?
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => HashMap::new(),
        Err(e) => return Err(e.to_string()),
    };
    if let Some(id) = id {
        if let Some(rule) = rule {
            rules.insert(id, rule);
        } else {
            rules.remove(&id);
        }
        write_json(&path, &rules)?;
    }
    Ok(rules)
}

#[tauri::command]
pub async fn template_libraries(
    workspace_path: String,
    change: Option<Change>,
) -> AppResult<Vec<Library>> {
    let root = crate::normalize_workspace_path_public(&workspace_path)?;
    tauri::async_runtime::spawn_blocking(move || register(&root, change))
        .await
        .map_err(stringify)?
}

fn read_version(root: &Path, id: &str, version: &str, project: Option<&str>) -> AppResult<Vec<u8>> {
    for l in load(&safe_join_relative(
        root,
        ".legalbiz/template-libraries.json",
    )?)? {
        if !l.enabled || l.offline {
            continue;
        }
        let Some(item) = l.files.iter().find(|f| f.metadata.id == id && !f.missing) else {
            continue;
        };
        if !l.scope.is_empty() {
            let record = crate::workspace::read_record(root, project.ok_or("请指定关联项目")?)?;
            let client = record
                .fields
                .get("client_id")
                .and_then(|v| v.as_str())
                .unwrap_or_default();
            if l.scope != format!("project:{}", record.id)
                && (client.is_empty() || l.scope != format!("client:{client}"))
            {
                return Err("该模板不适用于当前项目。".into());
            }
        }
        if l.path.canonicalize().ok().as_ref() != Some(&l.path) {
            return Err("模板库路径已变化。".into());
        }
        // Folder names beginning with @ are literal, never project links.
        let path = safe_join_relative(&l.path, &format!("./{}", item.relative))?;
        let bytes = fs::read(path).map_err(stringify)?;
        if item.version != version || hash(&bytes) != version {
            return Err("模板版本已变化，请重新同步并核对内容。".into());
        }
        return Ok(bytes);
    }
    Err("模板已停用、移除或不可用，请重新选择。".into())
}

#[tauri::command]
pub fn read_library_template(
    workspace_path: String,
    id: String,
    version: String,
    project: Option<String>,
) -> AppResult<String> {
    use base64::Engine;
    let root = crate::normalize_workspace_path_public(&workspace_path)?;
    Ok(
        base64::engine::general_purpose::STANDARD.encode(read_version(
            &root,
            &id,
            &version,
            project.as_deref(),
        )?),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn doc(path: &Path, field: &str) {
        let mut zip = zip::ZipWriter::new(fs::File::create(path).unwrap());
        zip.start_file(
            "word/document.xml",
            zip::write::SimpleFileOptions::default(),
        )
        .unwrap();
        write!(zip, "<w:p><w:t>{{{field}}}</w:t></w:p>").unwrap();
        zip.finish().unwrap();
    }

    #[test]
    fn folders_survive_renames_and_reject_stale_references() {
        let vault = crate::records::tests::Vault::new();
        let root = vault.0.canonicalize().unwrap();
        let a = root.join("甲/模板");
        let b = root.join("乙/模板");
        for dir in [&a, &b] {
            fs::create_dir_all(dir.join("@项目")).unwrap();
            doc(&dir.join("@项目/律师函.docx"), "姓名");
            doc(&dir.join("~$临时.docx"), "忽略");
            fs::write(dir.join("损坏.docx"), "bad").unwrap();
            register(&root, Some(Change::Add { path: dir.clone() })).unwrap();
        }
        assert!(register(
            &root,
            Some(Change::Add {
                path: a.join("@项目")
            })
        )
        .is_err());
        assert!(register(
            &root,
            Some(Change::Add {
                path: root.join(".legalbiz")
            })
        )
        .is_err());
        let libs = register(&root, None).unwrap();
        assert_eq!(libs.len(), 2);
        assert_eq!(libs[0].files.len(), 1);
        assert_eq!(libs[0].errors.len(), 1);
        let first = &libs[0].files[0];
        assert_eq!(first.metadata.variables[0].placeholder, "姓名");
        assert_ne!(first.metadata.id, libs[1].files[0].metadata.id);
        let id = &first.metadata.id;
        let version = &first.version;
        let original = read_version(&root, id, version, None).unwrap();
        let moved = a.join("新名.docx");
        fs::rename(a.join("@项目/律师函.docx"), &moved).unwrap();
        let changed = register(&root, None).unwrap();
        assert_eq!(&changed[0].files[0].metadata.id, id);
        assert_eq!(original, read_version(&root, id, version, None).unwrap());
        doc(&moved, "当事人");
        assert!(read_version(&root, id, version, None).is_err());
        let changed = register(&root, Some(Change::Refresh)).unwrap();
        assert_eq!(changed[0].files[0].revision, 2);
        assert!(read_version(&root, id, version, None).is_err());
        let new_version = &changed[0].files[0].version;
        let new_bytes = read_version(&root, id, new_version, None).unwrap();
        let offline = root.join("新库");
        fs::rename(&a, &offline).unwrap();
        assert!(register(&root, None).unwrap()[0].offline);
        assert!(read_version(&root, id, new_version, None).is_err());
        let lib = libs[0].id.clone();
        register(
            &root,
            Some(Change::Relocate {
                id: lib.clone(),
                path: offline.clone(),
            }),
        )
        .unwrap();
        assert_eq!(
            new_bytes,
            read_version(&root, id, new_version, None).unwrap()
        );
        for (enabled, scope) in [(true, "project:another"), (false, "")] {
            register(
                &root,
                Some(Change::Update {
                    id: lib.clone(),
                    enabled,
                    preferred: false,
                    scope: scope.into(),
                }),
            )
            .unwrap();
            assert!(read_version(&root, id, new_version, None).is_err());
        }
        assert_eq!(
            register(&root, Some(Change::Remove { id: lib }))
                .unwrap()
                .len(),
            1
        );
        assert_eq!(new_bytes, fs::read(offline.join("新名.docx")).unwrap());
    }

    #[test]
    fn rule_is_scoped_to_one_workspace_and_can_be_reset() {
        let first = crate::records::tests::Vault::new();
        let other = crate::records::tests::Vault::new();
        let path = first.0.to_string_lossy().into_owned();
        let rule = serde_json::from_value(serde_json::json!({
            "kind":"授权委托书","version":"1","purpose":"律所文书","party":"自然人","disabled":true
        }))
        .unwrap();
        template_rules(path.clone(), Some("test".into()), Some(rule)).unwrap();
        let reopened = template_rules(path.clone(), None, None).unwrap();
        assert_eq!(reopened["test"].party.as_deref(), Some("自然人"));
        assert_eq!(reopened["test"].disabled, Some(true));
        assert!(
            template_rules(other.0.to_string_lossy().into_owned(), None, None)
                .unwrap()
                .is_empty()
        );
        assert!(template_rules(path, Some("test".into()), None)
            .unwrap()
            .is_empty());
    }

    #[test]
    fn draft_origin_is_written_to_workspace_without_changing_word() {
        use base64::Engine;
        let vault = crate::records::tests::Vault::new();
        let reference = serde_json::json!({"id":"L014","version":"abc","title":"民事起诉状"});
        let draft = crate::drafting::drafting_save_draft(
            vault.0.to_string_lossy().into_owned(),
            base64::engine::general_purpose::STANDARD.encode("仅草稿"),
            "起诉状".into(),
            None,
            Some(reference.clone()),
        )
        .unwrap();
        assert_eq!(fs::read_to_string(vault.0.join(&draft)).unwrap(), "仅草稿");
        let file = fs::read_dir(vault.0.join(".legalbiz/draft-sources"))
            .unwrap()
            .next()
            .unwrap()
            .unwrap();
        let source: serde_json::Value =
            serde_json::from_slice(&fs::read(file.path()).unwrap()).unwrap();
        assert_eq!(source["draft"], draft);
        assert_eq!(source["template"], reference);
    }
}
