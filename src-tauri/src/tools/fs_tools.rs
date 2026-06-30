use std::fs;
use std::path::Path;
use std::time::UNIX_EPOCH;

use crate::tools::safety::{overwrite_guard, path_containment_check};

// ---------------------------------------------------------------------------
// Internal implementations (reusable by agent loop)
// ---------------------------------------------------------------------------

/// List all files/folders in a directory within workspace.
/// Returns JSON array of {name, path, is_dir, size, modified}.
pub fn list_dir_impl(root: &Path, relative_path: &str) -> Result<String, String> {
    let target = root.join(relative_path);
    let _ = path_containment_check(&target, root)?;
    if !target.is_dir() {
        return Err(format!("路径不是目录: {}", relative_path));
    }
    let mut items: Vec<serde_json::Value> = Vec::new();
    let entries =
        fs::read_dir(&target).map_err(|e| format!("读取目录失败: {}", e))?;
    for entry in entries {
        let entry = entry.map_err(|e| format!("读取目录项失败: {}", e))?;
        let path = entry.path();
        let metadata = entry
            .metadata()
            .map_err(|e| format!("读取元数据失败: {}", e))?;
        let name = path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .to_string();
        let relative = path
            .strip_prefix(root)
            .unwrap_or(&path)
            .to_string_lossy()
            .to_string();
        let modified = metadata
            .modified()
            .unwrap_or(UNIX_EPOCH)
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        // Skip hidden files and directories
        if name.starts_with('.') {
            continue;
        }
        items.push(serde_json::json!({
            "name": name,
            "path": relative,
            "is_dir": metadata.is_dir(),
            "size": metadata.len(),
            "modified": modified,
        }));
    }
    // Sort: directories first, then by name
    items.sort_by(|a, b| {
        let a_dir = a["is_dir"].as_bool().unwrap_or(false);
        let b_dir = b["is_dir"].as_bool().unwrap_or(false);
        b_dir
            .cmp(&a_dir)
            .then_with(|| a["name"].as_str().unwrap_or("").cmp(b["name"].as_str().unwrap_or("")))
    });
    serde_json::to_string(&items).map_err(|e| format!("序列化失败: {}", e))
}

/// Read a file's text content (capped at 8000 chars to avoid token blowup).
pub fn read_document_impl(root: &Path, relative_path: &str) -> Result<String, String> {
    let target = root.join(relative_path);
    let _ = path_containment_check(&target, root)?;
    if !target.is_file() {
        return Err(format!("文件不存在: {}", relative_path));
    }
    let ext = target
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    let is_text = matches!(
        ext.as_str(),
        "md"
            | "markdown"
            | "txt"
            | "text"
            | "csv"
            | "json"
            | "yaml"
            | "yml"
            | "html"
            | "htm"
            | "xml"
            | "log"
            | "toml"
            | "ini"
            | "cfg"
    );
    if !is_text {
        return Err(format!(
            "不支持读取此文件类型: .{}（仅支持文本文件）",
            ext
        ));
    }
    let content =
        fs::read_to_string(&target).map_err(|e| format!("读取文件失败: {}", e))?;
    let total = content.chars().count();
    if total > 8000 {
        let truncated: String = content.chars().take(8000).collect();
        Ok(format!(
            "{}\n\n[内容已截断，原文共 {} 字符]",
            truncated, total
        ))
    } else {
        Ok(content)
    }
}

/// Get file metadata as JSON.
pub fn stat_file_impl(root: &Path, relative_path: &str) -> Result<String, String> {
    let target = root.join(relative_path);
    let _ = path_containment_check(&target, root)?;
    if !target.exists() {
        return Err(format!("路径不存在: {}", relative_path));
    }
    let metadata = fs::metadata(&target).map_err(|e| format!("读取元数据失败: {}", e))?;
    let name = target
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_string();
    let modified = metadata
        .modified()
        .unwrap_or(UNIX_EPOCH)
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let result = serde_json::json!({
        "name": name,
        "path": relative_path,
        "size": metadata.len(),
        "modified": modified,
        "is_dir": metadata.is_dir(),
    });
    serde_json::to_string(&result).map_err(|e| format!("序列化失败: {}", e))
}

/// Move a file to a new location (with overwrite guard).
/// Both source and dest must be within workspace_root.
pub fn move_file_impl(root: &Path, source: &str, dest: &str) -> Result<String, String> {
    let source_path = root.join(source);
    let _ = path_containment_check(&source_path, root)?;
    if !source_path.is_file() {
        return Err(format!("源文件不存在: {}", source));
    }
    let dest_path = root.join(dest);
    let _ = path_containment_check(&dest_path, root)?;
    // Ensure parent directory exists
    if let Some(parent) = dest_path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("创建目标目录失败: {}", e))?;
    }
    let final_dest = overwrite_guard(&dest_path);
    fs::rename(&source_path, &final_dest)
        .map_err(|e| format!("移动文件失败: {}", e))?;
    let final_relative = final_dest
        .strip_prefix(root)
        .unwrap_or(&final_dest)
        .to_string_lossy()
        .to_string();
    Ok(format!("已移动: {} -> {}", source, final_relative))
}

/// Recursively scan all non-hidden files in a directory.
/// Returns JSON array of {path, name, size, modified, is_dir}.
pub fn scan_folder_impl(root: &Path, relative_path: &str) -> Result<String, String> {
    let target = root.join(relative_path);
    let _ = path_containment_check(&target, root)?;
    if !target.is_dir() {
        return Err(format!("路径不是目录: {}", relative_path));
    }
    let mut items: Vec<serde_json::Value> = Vec::new();
    for entry in walkdir::WalkDir::new(&target)
        .max_depth(8)
        .into_iter()
        .filter_map(|e| e.ok())
    {
        let path = entry.path();
        // Skip hidden files/dirs and case-meta directory
        let name = path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .to_string();
        if name.starts_with('.') || name == ".case-meta" {
            if entry.file_type().is_dir() {
                continue;
            }
            continue;
        }
        if !entry.file_type().is_file() {
            continue;
        }
        let metadata = entry.metadata().unwrap_or_else(|_| std::fs::Metadata::fake());
        let relative = path
            .strip_prefix(root)
            .unwrap_or(path)
            .to_string_lossy()
            .to_string();
        let size = metadata.len();
        let modified = metadata
            .modified()
            .unwrap_or(UNIX_EPOCH)
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        items.push(serde_json::json!({
            "path": relative,
            "name": name,
            "size": size,
            "modified": modified,
        }));
    }
    items.sort_by(|a, b| {
        a["path"]
            .as_str()
            .unwrap_or("")
            .cmp(b["path"].as_str().unwrap_or(""))
    });
    serde_json::to_string(&items).map_err(|e| format!("序列化失败: {}", e))
}

// ---------------------------------------------------------------------------
// Tauri command wrappers
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn agent_list_dir(workspace_root: String, relative_path: String) -> Result<String, String> {
    let root = Path::new(&workspace_root);
    list_dir_impl(root, &relative_path)
}

#[tauri::command]
pub fn agent_read_document(workspace_root: String, relative_path: String) -> Result<String, String> {
    let root = Path::new(&workspace_root);
    read_document_impl(root, &relative_path)
}

#[tauri::command]
pub fn agent_stat_file(workspace_root: String, relative_path: String) -> Result<String, String> {
    let root = Path::new(&workspace_root);
    stat_file_impl(root, &relative_path)
}

#[tauri::command]
pub fn agent_move_file(
    workspace_root: String,
    source: String,
    dest: String,
) -> Result<String, String> {
    let root = Path::new(&workspace_root);
    move_file_impl(root, &source, &dest)
}

// Helper for Metadata::fake() on wasm/unix fallback
trait FakeMetadata {
    fn fake() -> Self;
}
impl FakeMetadata for std::fs::Metadata {
    fn fake() -> Self {
        // Use a temp file to get a real Metadata instance as fallback
        std::fs::metadata(Path::new(".")).unwrap_or_else(|_| {
            // Last resort: create a tiny temp file
            let tmp = std::env::temp_dir().join(".legalbiz_meta_fallback");
            let _ = std::fs::write(&tmp, "");
            let meta = std::fs::metadata(&tmp).unwrap();
            let _ = std::fs::remove_file(&tmp);
            meta
        })
    }
}
