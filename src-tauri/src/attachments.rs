use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use crate::AppResult;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentEntry {
    pub name: String,
    pub size: u64,
    pub modified: String,
    pub absolute_path: String,
    pub kind: String,
}

/// 计算给定记录的附件目录：
///   `<dir>/index.md`   →  `<dir>/attachments`
///   `<dir>/<id>.md`    →  `<dir>/<id>-attachments`
///
/// record_path 必须是工作区内的相对路径（拒绝绝对路径与 `..`），
/// 防止附件目录被解析到工作区之外。
pub(crate) fn resolve_attachments_dir(
    workspace_root: &Path,
    record_path: &str,
) -> AppResult<PathBuf> {
    let abs = crate::workspace::safe_join_relative(workspace_root, record_path.trim())?;
    let parent = abs.parent().unwrap_or(workspace_root).to_path_buf();
    let file_name = abs.file_name().and_then(|s| s.to_str()).unwrap_or("");
    let stem = abs.file_stem().and_then(|s| s.to_str()).unwrap_or("record");
    let dir = if file_name == "index.md" {
        parent.join("attachments")
    } else {
        parent.join(format!("{}-attachments", stem))
    };
    if dir.is_symlink() {
        return Err("附件目录不能是符号链接。".into());
    }
    Ok(dir)
}

#[tauri::command]
pub fn record_attachments_dir(workspace_path: String, record_path: String) -> AppResult<String> {
    let root = crate::normalize_workspace_path_public(&workspace_path)?;
    let dir = resolve_attachments_dir(&root, &record_path)?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.to_string_lossy().to_string())
}

#[tauri::command]
pub fn list_attachments(
    workspace_path: String,
    record_path: String,
) -> AppResult<Vec<AttachmentEntry>> {
    let root = crate::normalize_workspace_path_public(&workspace_path)?;
    let dir = resolve_attachments_dir(&root, &record_path)?;
    if !dir.exists() {
        return Ok(Vec::new());
    }
    let mut entries: Vec<AttachmentEntry> = Vec::new();
    for entry in fs::read_dir(&dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let file_type = entry.file_type().map_err(|e| e.to_string())?;
        if !file_type.is_file() {
            continue;
        }
        let metadata = entry.metadata().map_err(|e| e.to_string())?;
        let modified = metadata
            .modified()
            .ok()
            .map(|t| {
                let dt: chrono::DateTime<chrono::Local> = t.into();
                dt.format("%Y-%m-%d %H:%M").to_string()
            })
            .unwrap_or_default();
        let path = entry.path();
        let kind = path
            .extension()
            .and_then(|s| s.to_str())
            .map(|s| s.to_lowercase())
            .unwrap_or_default();
        entries.push(AttachmentEntry {
            name: entry.file_name().to_string_lossy().to_string(),
            size: metadata.len(),
            modified,
            absolute_path: path.to_string_lossy().to_string(),
            kind,
        });
    }
    entries.sort_by(|a, b| b.modified.cmp(&a.modified).then(a.name.cmp(&b.name)));
    Ok(entries)
}

#[tauri::command]
pub fn add_attachments(
    workspace_path: String,
    record_path: String,
    src_paths: Vec<String>,
) -> AppResult<Vec<String>> {
    let root = crate::normalize_workspace_path_public(&workspace_path)?;
    let dir = resolve_attachments_dir(&root, &record_path)?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let mut copied = Vec::new();
    for src in src_paths {
        let src_path = PathBuf::from(&src);
        if !src_path.is_file() {
            continue;
        }
        let file_name = src_path
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or_else(|| format!("无法读取文件名：{}", src))?;
        let mut dest = dir.join(file_name);
        if dest.exists() {
            let stem = dest
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("file")
                .to_string();
            let ext = dest
                .extension()
                .and_then(|s| s.to_str())
                .map(|s| format!(".{}", s))
                .unwrap_or_default();
            let mut idx = 1;
            loop {
                let candidate = dir.join(format!("{}-{}{}", stem, idx, ext));
                if !candidate.exists() {
                    dest = candidate;
                    break;
                }
                idx += 1;
                if idx > 999 {
                    return Err("重名附件过多，未覆盖原件。".into());
                }
            }
        }
        fs::copy(&src_path, &dest).map_err(|e| e.to_string())?;
        copied.push(dest.to_string_lossy().to_string());
    }
    Ok(copied)
}

#[tauri::command]
pub fn delete_attachment(
    workspace_path: String,
    record_path: String,
    name: String,
) -> AppResult<()> {
    let root = crate::normalize_workspace_path_public(&workspace_path)?;
    let dir = resolve_attachments_dir(&root, &record_path)?;
    let target = dir.join(&name);
    if !target.exists() {
        return Err("附件不存在".into());
    }
    let canon_dir = dir.canonicalize().map_err(|e| e.to_string())?;
    let canon_target = target.canonicalize().map_err(|e| e.to_string())?;
    if !canon_target.starts_with(&canon_dir) {
        return Err("路径不在附件目录内".into());
    }
    fs::remove_file(&canon_target).map_err(|e| e.to_string())
}

pub fn validate_open_path(target: &Path, allowed_roots: &[PathBuf]) -> AppResult<PathBuf> {
    if !target.exists() {
        return Err(format!("路径不存在：{}", target.display()));
    }
    if allowed_roots.is_empty() {
        return Err("安全拦截：当前未打开有效工作区，拒绝打开外部路径。".into());
    }
    for root in allowed_roots {
        if let Ok(canon) = crate::tools::safety::path_containment_check(target, root) {
            return Ok(canon);
        }
    }
    Err(format!(
        "安全拦截：路径 {} 不在允许的工作区或已登记项目目录内。",
        target.display()
    ))
}

fn collect_allowed_open_roots(workspace_path: Option<&str>) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    let ws = workspace_path
        .and_then(|p| crate::normalize_workspace_path_public(p).ok())
        .or_else(crate::record_index::active_root);
    if let Some(root) = ws {
        if let Ok(registry) = crate::projects::load(&root) {
            for link in registry.links {
                let p = PathBuf::from(&link.dir);
                if p.exists() {
                    roots.push(p);
                }
            }
        }
        if let Ok(config) = crate::workspace::read_or_create_config(&root) {
            if !config.drafting.template_dir.trim().is_empty() {
                let custom_tpl = &config.drafting.template_dir;
                let p = PathBuf::from(custom_tpl);
                if p.exists() {
                    roots.push(p);
                }
            }
        }
        roots.push(root);
    }
    roots
}

#[tauri::command]
pub fn open_path_in_finder(path: String, workspace_path: Option<String>) -> AppResult<()> {
    let p = PathBuf::from(&path);
    let allowed = collect_allowed_open_roots(workspace_path.as_deref());
    let checked = validate_open_path(&p, &allowed)?;
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(&checked)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "windows")]
    {
        Command::new("explorer")
            .arg(&checked)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        Command::new("xdg-open")
            .arg(&checked)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod open_path_tests {
    use super::*;

    #[test]
    fn open_path_allows_workspace_and_registered_roots_and_rejects_escape() {
        let base = std::env::temp_dir().join(format!("legalbiz-open-path-{}", std::process::id()));
        let ws = base.join("ws");
        let ext = base.join("ext-project");
        let outside = base.join("secret.txt");
        let ws_file = ws.join("cases/a.md");
        let ext_file = ext.join("doc.docx");
        fs::create_dir_all(ws_file.parent().unwrap()).unwrap();
        fs::create_dir_all(&ext).unwrap();
        fs::write(&ws_file, "ok").unwrap();
        fs::write(&ext_file, "ok").unwrap();
        fs::write(&outside, "secret").unwrap();

        let allowed = vec![ws.clone(), ext.clone()];
        assert!(validate_open_path(&ws_file, &allowed).is_ok());
        assert!(validate_open_path(&ext_file, &allowed).is_ok());
        assert!(validate_open_path(&outside, &allowed).is_err());
        assert!(validate_open_path(&ws.join("../secret.txt"), &allowed).is_err());
        assert!(validate_open_path(&ws_file, &[]).is_err());

        let _ = fs::remove_dir_all(&base);
    }
}
