use chrono::Local;
use serde::Serialize;
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use walkdir::WalkDir;

use crate::workspace::{render_markdown, safe_join_relative, split_frontmatter, stringify};
use crate::{normalize_workspace_path_public, AppResult};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteSummary {
    pub id: String,
    pub title: String,
    pub created_at: String,
    pub updated_at: String,
    pub tags: Vec<String>,
    pub related_records: Vec<String>,
    pub path: String,
    pub body_preview: String,
    pub revision: String,
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

fn now_iso() -> String {
    Local::now().format("%Y-%m-%dT%H:%M:%S").to_string()
}

/// 根据工作区中实际的案件路径定位笔记和草稿，不能从创建日期推算案件年份。
pub(crate) fn related_dir(
    root: &Path,
    record_id: Option<&str>,
    module: Option<&str>,
    folder: &str,
    fallback: &str,
) -> AppResult<PathBuf> {
    if let Some(id) = record_id.filter(|s| !s.trim().is_empty()) {
        let record = crate::workspace::record_by_id(root, id)?;
        if module.is_some_and(|m| !m.is_empty() && m != record.module) {
            return Err("关联记录类型已改变，请刷新后重试。".into());
        }
        if matches!(record.module.as_str(), "litigation" | "non_litigation") {
            let path = Path::new(record.path.as_deref().ok_or("案件记录缺少路径。")?);
            let dir = path.parent().ok_or("案件目录无效。")?.join(folder);
            return safe_join_relative(root, &dir.to_string_lossy());
        }
    }
    safe_join_relative(root, fallback)
}

fn new_note(path: &Path, content: &str) -> AppResult<()> {
    let mut file =
        fs::File::create_new(path).map_err(|e| format!("无法新建笔记，原文件未覆盖：{e}"))?;
    if let Err(e) = file
        .write_all(content.as_bytes())
        .and_then(|_| file.sync_all())
    {
        drop(file);
        let _ = fs::remove_file(path);
        return Err(stringify(e));
    }
    Ok(())
}

fn is_note_path(relative: &Path) -> bool {
    let parts: Vec<_> = relative.iter().collect();
    if relative.extension().is_none_or(|s| s != "md") || parts.iter().any(|s| *s == ".legalbiz") {
        return false;
    }
    matches!(parts.as_slice(), [folder, ..] if *folder=="notes")
        || matches!(parts.as_slice(), [folder,_,_,notes,..] if *folder=="matters" && *notes=="notes")
        // 登记的项目文件夹：`@id/notes/…`
        || matches!(parts.as_slice(), [link, notes, ..] if link.to_string_lossy().starts_with('@') && *notes=="notes")
}

fn note_target(root: &Path, relative: &str) -> AppResult<PathBuf> {
    if !is_note_path(Path::new(relative)) {
        return Err("笔记必须位于工作区笔记目录内。".into());
    }
    safe_join_relative(root, relative)
}

fn lock_notes(root: &Path) -> AppResult<fs::File> {
    let lock = fs::OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .truncate(false)
        .open(safe_join_relative(root, ".legalbiz/notes.lock")?)
        .map_err(stringify)?;
    lock.try_lock()
        .map_err(|e| format!("笔记正在保存，请稍后重试：{e}"))?;
    Ok(lock)
}

fn revision(raw: &str) -> String {
    format!("{:x}", Sha256::digest(raw.as_bytes()))
}

fn checked_note(target: &Path, expected: Option<&str>) -> AppResult<String> {
    let raw = fs::read_to_string(target).map_err(stringify)?;
    if expected != Some(revision(&raw).as_str()) {
        return Err("笔记已被修改，请保留当前草稿，刷新并核对后再操作。".into());
    }
    Ok(raw)
}

fn note_paths(root: &Path) -> impl Iterator<Item = PathBuf> + '_ {
    let linked = crate::projects::load(root)
        .map(|registry| registry.links)
        .unwrap_or_default();
    ["notes", "matters"]
        .into_iter()
        .flat_map(move |name| {
            WalkDir::new(root.join(name))
                .max_depth(6)
                .follow_root_links(false)
                .into_iter()
                .filter_entry(move |entry| {
                    entry.file_name() != ".legalbiz"
                        && (name == "notes" || entry.depth() != 3 || entry.file_name() == "notes")
                })
                .filter_map(Result::ok)
                .filter(|entry| entry.file_type().is_file())
                .map(|entry| entry.into_path())
        })
        // 登记的项目文件夹里的 notes 目录（工作区内外的链接）。
        .chain(linked.into_iter().flat_map(|link| {
            WalkDir::new(link.path().join("notes"))
                .max_depth(4)
                .into_iter()
                .filter_map(Result::ok)
                .filter(|entry| entry.file_type().is_file())
                .map(|entry| entry.into_path())
        }))
        .filter(move |path| {
            let key = crate::workspace::relative_path(root, path);
            is_note_path(Path::new(&key))
        })
}

fn next_note_id(root: &Path) -> AppResult<String> {
    let prefix = format!("NOTE-{}-", Local::now().format("%Y"));
    let mut highest = 0u32;
    for path in note_paths(root) {
        let sequence = |id: &str| id.strip_prefix(&prefix).and_then(|n| n.parse::<u32>().ok());
        if let Some(n) = path.file_stem().and_then(|s| s.to_str()).and_then(sequence) {
            highest = highest.max(n);
        } else if let Some(n) = parse_note(root, &path).and_then(|note| sequence(&note.id)) {
            highest = highest.max(n);
        }
    }
    let next = highest.checked_add(1).ok_or("笔记编号已用尽。")?;
    Ok(format!("{prefix}{next:04}"))
}

fn parse_note(root: &Path, path: &Path) -> Option<NoteSummary> {
    let raw = fs::read_to_string(path).ok()?;
    let (fm, body) = split_frontmatter(&raw)?;
    let val: Value = serde_yaml::from_str(fm).ok()?;
    let map = val.as_object()?;

    let id = map
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let title = map
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let created_at = map
        .get("created_at")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let updated_at = map
        .get("updated_at")
        .and_then(Value::as_str)
        .unwrap_or(&created_at)
        .to_string();
    let tags = map
        .get("tags")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(String::from)
                .collect()
        })
        .unwrap_or_default();
    let related_records = map
        .get("related_records")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(String::from)
                .collect()
        })
        .unwrap_or_default();

    let relative = crate::workspace::relative_path(root, path).replace('\\', "/");
    let trimmed_body = body.trim();
    let preview: String = trimmed_body.chars().take(200).collect();

    Some(NoteSummary {
        id,
        title,
        created_at,
        updated_at,
        tags,
        related_records,
        path: relative,
        body_preview: preview,
        revision: revision(&raw),
    })
}

fn collect_notes(root: &Path) -> Vec<NoteSummary> {
    let mut notes: Vec<_> = note_paths(root)
        .filter_map(|path| parse_note(root, &path))
        .filter(|note| !note.id.is_empty())
        .collect();
    notes.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    notes
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn note_save(
    workspace_path: String,
    title: String,
    body: String,
    tags: Vec<String>,
    related_record_id: Option<String>,
    related_module: Option<String>,
) -> AppResult<String> {
    let root = normalize_workspace_path_public(&workspace_path)?;
    let _lock = lock_notes(&root)?;
    let id = next_note_id(&root)?;
    let now = now_iso();
    let year = &now[..4];

    let save_dir = related_dir(
        &root,
        related_record_id.as_deref(),
        related_module.as_deref(),
        "notes",
        &format!("notes/{year}"),
    )?;
    fs::create_dir_all(&save_dir).map_err(stringify)?;
    let target = save_dir.join(format!("{}.md", id));

    let mut fields = Map::new();
    fields.insert("id".into(), Value::String(id.clone()));
    fields.insert(
        "title".into(),
        Value::String(if title.is_empty() {
            format!("笔记 {}", now)
        } else {
            title
        }),
    );
    fields.insert("created_at".into(), Value::String(now.clone()));
    fields.insert("updated_at".into(), Value::String(now));
    fields.insert(
        "tags".into(),
        Value::Array(tags.into_iter().map(Value::String).collect()),
    );
    let related: Vec<Value> = related_record_id
        .iter()
        .map(|r| Value::String(r.clone()))
        .collect();
    fields.insert("related_records".into(), Value::Array(related));
    fields.insert("source".into(), Value::String("quick_note".into()));

    let md = render_markdown(&fields, &body)?;
    new_note(&target, &md)?;

    Ok(crate::workspace::relative_path(&root, &target).replace('\\', "/"))
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn note_update(
    workspace_path: String,
    note_path: String,
    title: String,
    body: String,
    tags: Vec<String>,
    related_record_id: Option<String>,
    related_module: Option<String>,
    expected_revision: Option<String>,
) -> AppResult<String> {
    let root = normalize_workspace_path_public(&workspace_path)?;
    let _lock = lock_notes(&root)?;
    let target = note_target(&root, note_path.trim())?;
    if !target.exists() {
        return Err(format!("笔记文件不存在：{}", note_path));
    }

    // Read existing to preserve id and created_at
    let raw = checked_note(&target, expected_revision.as_deref())?;
    let (fm, _) = split_frontmatter(&raw).ok_or("笔记缺少 frontmatter".to_string())?;
    let existing: Value = serde_yaml::from_str(fm).map_err(stringify)?;
    let existing_map = existing.as_object().ok_or("frontmatter 格式异常")?;

    let id = existing_map
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let created_at = existing_map
        .get("created_at")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();

    let mut fields = existing_map.clone();
    fields.insert("id".into(), Value::String(id.clone()));
    fields.insert(
        "title".into(),
        Value::String(if title.is_empty() {
            existing_map
                .get("title")
                .and_then(Value::as_str)
                .unwrap_or("无标题")
                .to_string()
        } else {
            title
        }),
    );
    fields.insert("created_at".into(), Value::String(created_at.clone()));
    fields.insert("updated_at".into(), Value::String(now_iso()));
    fields.insert(
        "tags".into(),
        Value::Array(tags.into_iter().map(Value::String).collect()),
    );

    let mut related = existing_map
        .get("related_records")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    if !related.is_empty() {
        related.remove(0);
    }
    if let Some(rid) = &related_record_id {
        related.retain(|v| v.as_str() != Some(rid));
        related.insert(0, Value::String(rid.clone()));
    }
    fields.insert("related_records".into(), Value::Array(related));
    let md = render_markdown(&fields, &body)?;
    let year = created_at
        .get(..4)
        .filter(|s| s.bytes().all(|b| b.is_ascii_digit()))
        .ok_or("笔记创建年份无效，未修改文件。")?;
    let new_dir = related_dir(
        &root,
        related_record_id.as_deref(),
        related_module.as_deref(),
        "notes",
        &format!("notes/{year}"),
    )?;
    let new_target = new_dir.join(target.file_name().ok_or("笔记文件名无效。")?);
    if new_target == target {
        crate::workspace::atomic_write(&target, md)?;
        return Ok(note_path);
    }
    fs::create_dir_all(&new_dir).map_err(stringify)?;
    new_note(&new_target, &md)?;
    if let Err(e) = fs::remove_file(&target) {
        let _ = fs::remove_file(&new_target);
        return Err(format!("笔记迁移失败：{e}"));
    }
    Ok(crate::workspace::relative_path(&root, &new_target).replace('\\', "/"))
}

#[tauri::command]
pub fn note_delete(
    workspace_path: String,
    note_path: String,
    expected_revision: Option<String>,
) -> AppResult<()> {
    let root = normalize_workspace_path_public(&workspace_path)?;
    let _lock = lock_notes(&root)?;
    let target = note_target(&root, note_path.trim())?;
    checked_note(&target, expected_revision.as_deref())?;
    fs::remove_file(&target).map_err(stringify)
}

#[tauri::command]
pub fn note_list(workspace_path: String) -> AppResult<Vec<NoteSummary>> {
    let root = normalize_workspace_path_public(&workspace_path)?;
    Ok(collect_notes(&root))
}

#[tauri::command]
pub fn note_read_body(
    workspace_path: String,
    note_path: String,
    expected_revision: Option<String>,
) -> AppResult<String> {
    let root = normalize_workspace_path_public(&workspace_path)?;
    let target = note_target(&root, note_path.trim())?;
    if !target.exists() {
        return Err("笔记文件不存在".into());
    }
    let raw = match expected_revision.as_deref() {
        Some(rev) => checked_note(&target, Some(rev))?,
        None => fs::read_to_string(&target).map_err(stringify)?,
    };
    match split_frontmatter(&raw) {
        Some((_, body)) => Ok(body.trim().to_string()),
        None => Ok(raw),
    }
}

#[tauri::command]
pub fn note_search(workspace_path: String, query: String) -> AppResult<Vec<NoteSummary>> {
    let root = normalize_workspace_path_public(&workspace_path)?;
    let q = query.to_lowercase();
    let all = collect_notes(&root);
    let filtered = all
        .into_iter()
        .filter(|n| {
            n.title.to_lowercase().contains(&q)
                || n.body_preview.to_lowercase().contains(&q)
                || n.tags.iter().any(|t| t.to_lowercase().contains(&q))
        })
        .collect();
    Ok(filtered)
}

// ---------------------------------------------------------------------------
// Folder listing
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteFolder {
    pub name: String,
    pub path: String,
    pub note_count: usize,
}

#[tauri::command]
pub fn note_list_folders(workspace_path: String) -> AppResult<Vec<NoteFolder>> {
    let root = normalize_workspace_path_public(&workspace_path)?;
    let mut folders: Vec<NoteFolder> = Vec::new();

    // Top-level notes directory
    let notes_dir = root.join("notes");
    if notes_dir.exists() {
        let count = collect_notes_in_dir(&root, &notes_dir);
        folders.push(NoteFolder {
            name: "notes".to_string(),
            path: "notes".to_string(),
            note_count: count,
        });
    }

    // Matter-specific notes directories
    let matters_dir = root.join("matters");
    if matters_dir.exists() {
        if let Ok(entries) = fs::read_dir(&matters_dir) {
            for year_entry in entries.flatten() {
                if !year_entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                    continue;
                }
                let year_dir = year_entry.path();
                if let Ok(matter_entries) = fs::read_dir(&year_dir) {
                    for matter_entry in matter_entries.flatten() {
                        if !matter_entry
                            .file_type()
                            .map(|t| t.is_dir())
                            .unwrap_or(false)
                        {
                            continue;
                        }
                        let matter_dir = matter_entry.path();
                        let notes_subdir = matter_dir.join("notes");
                        if notes_subdir.exists() {
                            let matter_id = matter_entry.file_name().to_string_lossy().to_string();
                            let count = collect_notes_in_dir(&root, &notes_subdir);
                            if count > 0 {
                                folders.push(NoteFolder {
                                    name: matter_id.clone(),
                                    path: format!(
                                        "matters/{}/{}/notes",
                                        year_entry.file_name().to_string_lossy(),
                                        matter_id
                                    ),
                                    note_count: count,
                                });
                            }
                        }
                    }
                }
            }
        }
    }

    // 登记的项目文件夹（工作区内外的链接）
    if let Ok(registry) = crate::projects::load(&root) {
        for link in registry.links {
            let notes_subdir = link.path().join("notes");
            if !notes_subdir.exists() {
                continue;
            }
            let count = collect_notes_in_dir(&root, &notes_subdir);
            if count > 0 {
                folders.push(NoteFolder {
                    name: link.name,
                    path: format!("@{}/notes", link.id),
                    note_count: count,
                });
            }
        }
    }

    Ok(folders)
}

fn collect_notes_in_dir(root: &Path, dir: &Path) -> usize {
    if !dir.exists() {
        return 0;
    }
    WalkDir::new(dir)
        .max_depth(3)
        .into_iter()
        .filter_map(Result::ok)
        .filter(|e| {
            e.file_type().is_file()
                && e.path().extension().and_then(|ext| ext.to_str()) == Some("md")
        })
        .filter(|e| parse_note(root, e.path()).is_some_and(|n| !n.id.is_empty()))
        .count()
}

// ---------------------------------------------------------------------------
// Full-text search
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn note_fulltext_search(workspace_path: String, query: String) -> AppResult<Vec<NoteSummary>> {
    let root = normalize_workspace_path_public(&workspace_path)?;
    let q = query.to_lowercase();
    let all = collect_notes(&root);
    let mut results: Vec<NoteSummary> = Vec::new();

    for note in all {
        // Quick check: title, tags, or preview match
        if note.title.to_lowercase().contains(&q)
            || note.tags.iter().any(|t| t.to_lowercase().contains(&q))
            || note.body_preview.to_lowercase().contains(&q)
        {
            results.push(note);
            continue;
        }

        // Full body search — read the file
        let target = match safe_join_relative(&root, note.path.trim()) {
            Ok(p) => p,
            Err(_) => continue,
        };
        if !target.exists() {
            continue;
        }

        let raw = match fs::read_to_string(&target) {
            Ok(r) => r,
            Err(_) => continue,
        };
        let body = match split_frontmatter(&raw) {
            Some((_, b)) => b.to_lowercase(),
            None => raw.to_lowercase(),
        };

        if body.contains(&q) {
            results.push(note);
        }
    }

    Ok(results)
}
