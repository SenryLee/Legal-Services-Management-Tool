use crate::workspace::{record_by_id, safe_join_relative};
use chrono::{Datelike, Local};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use crate::{
    create_record_internal, normalize_workspace_path_public, stringify, write_json, AppResult,
    WorkspaceSnapshot,
};

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InboxSourceFile {
    pub original_name: String,
    pub stored_path: String,
    pub size_bytes: u64,
    pub mime_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub content_hash: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InboxEntry {
    pub id: String,
    pub created_at: String,
    pub source_file: InboxSourceFile,
    pub pipeline: Option<Value>,
    pub user_decision: String, // "pending" | "confirmed" | "skipped"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InboxImportResult {
    pub inbox_id: String,
    pub stored_path: String,
    pub original_name: String,
    pub size_bytes: u64,
    pub mime_type: String,
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

fn inbox_root(root: &Path) -> PathBuf {
    root.join("inbox")
}

fn pending_dir(root: &Path) -> PathBuf {
    inbox_root(root).join("pending")
}

fn inbox_lock(root: &Path) -> AppResult<fs::File> {
    let file = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .read(true)
        .open(safe_join_relative(root, ".legalbiz/inbox.lock")?)
        .map_err(stringify)?;
    file.try_lock()
        .map_err(|e| format!("收件箱正在处理，请稍后重试：{e}"))?;
    Ok(file)
}

fn processed_dir(root: &Path) -> PathBuf {
    inbox_root(root).join("processed")
}

fn processed_entry_path(root: &Path, entry: &InboxEntry) -> PathBuf {
    let month = entry.created_at.chars().take(7).collect::<String>();
    processed_dir(root)
        .join(month)
        .join(format!("{}.json", entry.id))
}

fn next_inbox_id(root: &Path) -> String {
    let now = Local::now();
    let prefix = format!("INB-{}-{:02}-{:02}", now.year(), now.month(), now.day());

    let mut highest = 0u32;
    let dir = pending_dir(root);
    if dir.exists() {
        if let Ok(entries) = fs::read_dir(&dir) {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().to_string();
                if let Some(stripped) = name.strip_suffix(".json") {
                    if stripped.strip_prefix(&prefix).is_some() {
                        if let Some(num_str) = stripped.rsplit('-').next() {
                            if let Ok(num) = num_str.parse::<u32>() {
                                if num > highest {
                                    highest = num;
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    // Also scan processed dirs
    let proc_root = processed_dir(root);
    let month_dir = format!("{}-{:02}", now.year(), now.month());
    let proc_month = proc_root.join(&month_dir);
    if proc_month.exists() {
        if let Ok(entries) = fs::read_dir(&proc_month) {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().to_string();
                if let Some(stripped) = name.strip_suffix(".json") {
                    if let Some(num_str) = stripped.rsplit('-').next() {
                        if let Ok(num) = num_str.parse::<u32>() {
                            if num > highest {
                                highest = num;
                            }
                        }
                    }
                }
            }
        }
    }

    format!("{}-{:03}", prefix, highest + 1)
}

fn guess_mime_type(name: &str) -> String {
    let ext = name.rsplit('.').next().unwrap_or("").to_lowercase();
    match ext.as_str() {
        "pdf" => "application/pdf",
        "doc" => "application/msword",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xls" => "application/vnd.ms-excel",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "ppt" => "application/vnd.ms-powerpoint",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "gif" => "image/gif",
        "txt" => "text/plain",
        "md" => "text/markdown",
        "csv" => "text/csv",
        "json" => "application/json",
        "zip" => "application/zip",
        "rar" => "application/x-rar-compressed",
        _ => "application/octet-stream",
    }
    .to_string()
}

fn validate_name(value: &str) -> AppResult<()> {
    if value.trim().is_empty()
        || value.contains(['/', '\\', ':', '\0'])
        || matches!(value, "." | "..")
    {
        return Err("无效的收件箱文件名。".into());
    }
    Ok(())
}

fn pending_path(root: &Path, id: &str) -> AppResult<PathBuf> {
    validate_name(id)?;
    safe_join_relative(root, &format!("inbox/pending/{id}.json"))
}

fn save_entry_json(root: &Path, entry: &InboxEntry) -> AppResult<()> {
    let path = if entry.user_decision == "pending" {
        pending_path(root, &entry.id)?
    } else {
        validate_name(&entry.id)?;
        let month = entry.created_at.chars().take(7).collect::<String>();
        validate_name(&month)?;
        safe_join_relative(root, &format!("inbox/processed/{month}/{}.json", entry.id))?
    };
    fs::create_dir_all(path.parent().unwrap()).map_err(stringify)?;
    write_json(&path, entry)
}

fn read_pending(root: &Path, id: &str) -> AppResult<InboxEntry> {
    let raw = fs::read_to_string(pending_path(root, id)?)
        .map_err(|e| format!("无法读取待处理材料 {id}：{e}"))?;
    let mut entry: InboxEntry = serde_json::from_str(&raw).map_err(stringify)?;
    validate_name(&entry.created_at.chars().take(7).collect::<String>())?;
    if entry.id != id
        || entry.user_decision != "pending"
        || processed_entry_path(root, &entry).exists()
    {
        return Err("条目已处理或编号不匹配，请刷新收件箱。".into());
    }
    entry.source_file.stored_path = source_relative(&entry.source_file.stored_path)?;
    Ok(entry)
}

// 旧版条目使用绝对路径。迁移时只认原件目录及文件名，绝不跟随旧工作区地址。
fn source_relative(stored: &str) -> AppResult<String> {
    let portable = stored.replace('\\', "/");
    let name = portable
        .strip_prefix("inbox/sources/")
        .or_else(|| {
            portable
                .rsplit_once("/inbox/sources/")
                .map(|(_, name)| name)
        })
        .ok_or("收件箱原件路径无效。")?;
    validate_name(name)?;
    Ok(format!("inbox/sources/{name}"))
}

fn verified_source(root: &Path, entry: &InboxEntry) -> AppResult<PathBuf> {
    let file = &entry.source_file;
    let path = safe_join_relative(root, &source_relative(&file.stored_path)?)?;
    let metadata = fs::symlink_metadata(&path)
        .map_err(|e| format!("找不到当前工作区原件 {}：{e}", file.original_name))?;
    if !metadata.is_file()
        || metadata.len() != file.size_bytes
        || !path
            .canonicalize()
            .map_err(stringify)?
            .starts_with(root.canonicalize().map_err(stringify)?)
    {
        return Err(format!("原件已变化，无法处理：{}", file.original_name));
    }
    if let Some(expected) = &file.content_hash {
        if hash_file(&path, !expected.starts_with("sha256:"))? != *expected {
            return Err(format!("原件校验失败，请重新导入：{}", file.original_name));
        }
    }
    Ok(path)
}

fn store_file(
    dir: &Path,
    name: &str,
    mut data: impl Read,
    reuse_hash: Option<&str>,
) -> AppResult<PathBuf> {
    validate_name(name)?;
    fs::create_dir_all(dir).map_err(stringify)?;
    let path = Path::new(name);
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or(name);
    let ext = path
        .extension()
        .map(|s| format!(".{}", s.to_string_lossy()))
        .unwrap_or_default();
    for n in 0..=999 {
        let dest = if n == 0 {
            dir.join(name)
        } else {
            dir.join(format!("{stem}-{n}{ext}"))
        };
        let mut file = match fs::File::create_new(&dest) {
            Ok(f) => f,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                // 复制完成但写入状态失败时，重试复用已经核验的附件。
                if let Some(hash) = reuse_hash {
                    if !dest.is_symlink() && dest.is_file() && hash_file(&dest, false)? == hash {
                        return Ok(dest);
                    }
                }
                continue;
            }
            Err(e) => return Err(stringify(e)),
        };
        if let Err(err) = std::io::copy(&mut data, &mut file)
            .and_then(|_| file.flush())
            .and_then(|_| file.sync_all())
        {
            drop(file);
            let _ = fs::remove_file(&dest);
            return Err(stringify(err));
        }
        return Ok(dest);
    }
    Err("收件箱同名文件过多，未覆盖原件。".into())
}

fn read_entries_from_dir(dir: &Path) -> Vec<InboxEntry> {
    if !dir.exists() {
        return Vec::new();
    }
    let mut entries = Vec::new();
    if let Ok(read_dir) = fs::read_dir(dir) {
        for item in read_dir.flatten() {
            let path = item.path();
            if path.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            if let Ok(raw) = fs::read_to_string(&path) {
                if let Ok(entry) = serde_json::from_str::<InboxEntry>(&raw) {
                    entries.push(entry);
                }
            }
        }
    }
    entries.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    entries
}

fn update_hash(mut hash: u64, bytes: &[u8]) -> u64 {
    const FNV_PRIME: u64 = 0x0000_0100_0000_01b3;
    for byte in bytes {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(FNV_PRIME);
    }
    hash
}

fn hash_file(path: &Path, legacy: bool) -> AppResult<String> {
    let mut file = fs::File::open(path).map_err(stringify)?;
    if !legacy {
        let mut hash = Sha256::new();
        std::io::copy(&mut file, &mut hash).map_err(stringify)?;
        return Ok(format!("sha256:{:x}", hash.finalize()));
    }
    let mut hash = 0xcbf2_9ce4_8422_2325;
    let mut buffer = [0u8; 8192];
    loop {
        let read = file.read(&mut buffer).map_err(stringify)?;
        if read == 0 {
            break;
        }
        hash = update_hash(hash, &buffer[..read]);
    }
    Ok(format!("{hash:016x}"))
}

fn import_source(
    root: &Path,
    original_name: String,
    size_bytes: u64,
    mime_type: String,
    content_hash: String,
    data: impl Read,
) -> AppResult<InboxEntry> {
    let _guard = inbox_lock(root)?;
    let previous = read_entries_from_dir(&pending_dir(root))
        .into_iter()
        .find(|entry| {
            if entry.user_decision != "pending"
                || entry.source_file.size_bytes != size_bytes
                || processed_entry_path(root, entry).exists()
            {
                return false;
            }
            if let Some(hash) = &entry.source_file.content_hash {
                if hash.starts_with("sha256:") && hash != &content_hash {
                    return false;
                }
            }
            verified_source(root, entry)
                .is_ok_and(|path| hash_file(&path, false).is_ok_and(|s| s == content_hash))
        });
    if let Some(mut entry) = previous {
        entry.source_file.stored_path = source_relative(&entry.source_file.stored_path)?;
        return Ok(entry);
    }
    let dest = store_file(
        &safe_join_relative(root, "inbox/sources")?,
        &original_name,
        data,
        None,
    )?;
    if hash_file(&dest, false)? != content_hash {
        let _ = fs::remove_file(dest);
        return Err("导入期间原件发生变化，请重试。".into());
    }
    let entry = InboxEntry {
        id: next_inbox_id(root),
        created_at: Local::now().format("%Y-%m-%dT%H:%M:%S").to_string(),
        source_file: InboxSourceFile {
            original_name,
            stored_path: relative_path(root, &dest)?,
            size_bytes,
            mime_type,
            content_hash: Some(content_hash),
        },
        pipeline: None,
        user_decision: "pending".into(),
    };
    if let Err(e) = save_entry_json(root, &entry) {
        let _ = fs::remove_file(dest);
        return Err(e);
    }
    Ok(entry)
}

fn relative_path(root: &Path, path: &Path) -> AppResult<String> {
    Ok(path
        .strip_prefix(root)
        .map_err(stringify)?
        .to_string_lossy()
        .replace('\\', "/"))
}

#[tauri::command]
pub fn inbox_import_file(
    workspace_path: String,
    source_path: String,
) -> AppResult<InboxImportResult> {
    let entry = inbox_import_file_by_path(workspace_path, source_path)?;
    Ok(InboxImportResult {
        inbox_id: entry.id,
        stored_path: entry.source_file.stored_path,
        original_name: entry.source_file.original_name,
        size_bytes: entry.source_file.size_bytes,
        mime_type: entry.source_file.mime_type,
    })
}

#[tauri::command]
pub fn inbox_list_pending(workspace_path: String) -> AppResult<Vec<InboxEntry>> {
    let root = normalize_workspace_path_public(&workspace_path)?;
    let pending_root = pending_dir(&root);
    let mut pending = Vec::new();
    for mut entry in read_entries_from_dir(&pending_root) {
        if entry.user_decision == "pending" && !processed_entry_path(&root, &entry).exists() {
            entry.source_file.stored_path = source_relative(&entry.source_file.stored_path)?;
            pending.push(entry);
        }
    }
    let processed = safe_join_relative(&root, "inbox/processed")?;
    if processed.is_dir() {
        for month in fs::read_dir(processed).map_err(stringify)? {
            let month = month.map_err(stringify)?;
            if !month.file_type().map_err(stringify)?.is_dir() {
                continue;
            }
            for mut entry in read_entries_from_dir(&month.path()) {
                if entry.user_decision == "skipped" {
                    entry.source_file.stored_path =
                        source_relative(&entry.source_file.stored_path)?;
                    pending.push(entry);
                }
            }
        }
    }
    Ok(pending)
}

#[tauri::command]
pub fn inbox_save_analysis(workspace_path: String, entry: InboxEntry) -> AppResult<()> {
    let root = normalize_workspace_path_public(&workspace_path)?;
    let _guard = inbox_lock(&root)?;
    let mut pending = read_pending(&root, &entry.id)?;
    pending.pipeline = entry.pipeline;
    save_entry_json(&root, &pending)
}

fn attach_and_finish(
    root: &Path,
    mut entry: InboxEntry,
    source: &Path,
    record_path: &str,
) -> AppResult<WorkspaceSnapshot> {
    let dir = crate::attachments::resolve_attachments_dir(root, record_path)?;
    let dir = safe_join_relative(root, &relative_path(root, &dir)?)?;
    let name = source
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or("收件箱原件名无效。")?;
    let hash = hash_file(source, false)?;
    let dest = store_file(
        &dir,
        name,
        fs::File::open(source).map_err(stringify)?,
        Some(&hash),
    )?;
    if hash_file(&dest, false)? != hash {
        return Err("归档附件校验失败，原件仍在收件箱。".into());
    }
    entry.source_file.stored_path = relative_path(root, &dest)?;
    entry.source_file.content_hash = Some(hash);
    entry.user_decision = "confirmed".into();
    save_entry_json(root, &entry)?;
    // 完成标记先于原件清理。中断后已处理项不能再次建档。
    fs::remove_file(pending_path(root, &entry.id)?)
        .map_err(|e| format!("归档完成，清理待处理条目失败：{e}"))?;
    fs::remove_file(source).map_err(|e| format!("归档完成，清理原件副本失败：{e}"))?;
    crate::record_index::with_index(root, |index| Ok(index.snapshot()))
}

#[tauri::command]
pub fn inbox_confirm_create(
    workspace_path: String,
    inbox_id: String,
    module_key: String,
    mut fields: Map<String, Value>,
    body: String,
) -> AppResult<WorkspaceSnapshot> {
    let root = normalize_workspace_path_public(&workspace_path)?;
    let _guard = inbox_lock(&root)?;
    let entry = read_pending(&root, &inbox_id)?;
    let source = verified_source(&root, &entry)?;
    let prior = crate::record_index::with_index(&root, |index| {
        let mut created = index.records().filter(|r| {
            r.fields.get("_inbox_id").and_then(Value::as_str) == Some(inbox_id.as_str())
        });
        let id = created.next().map(|r| r.id.clone());
        if created.next().is_some() {
            return Err("同一材料已关联多份记录，请核实。".into());
        }
        Ok(id)
    })?;
    let path = if let Some(id) = prior {
        let record = record_by_id(&root, &id)?;
        if record.module != module_key
            || record.fields.get("_inbox_id").and_then(Value::as_str) != Some(inbox_id.as_str())
        {
            return Err("已有建档记录与本次确认冲突，请核实后关联原件。".into());
        }
        record.path.ok_or("已有记录缺少路径。")?
    } else {
        fields.insert("_inbox_id".into(), Value::String(inbox_id));
        let (target, _) = create_record_internal(&root, &module_key, fields, body)?;
        relative_path(&root, &target)?
    };
    attach_and_finish(&root, entry, &source, &path)
}

#[tauri::command]
pub fn inbox_confirm_attach(
    workspace_path: String,
    inbox_id: String,
    target_record_id: String,
    target_module: String,
) -> AppResult<WorkspaceSnapshot> {
    let root = normalize_workspace_path_public(&workspace_path)?;
    let _guard = inbox_lock(&root)?;
    let entry = read_pending(&root, &inbox_id)?;
    let source = verified_source(&root, &entry)?;
    let record = record_by_id(&root, &target_record_id)?;
    if record.module != target_module {
        return Err("目标记录模块不匹配。".into());
    }
    attach_and_finish(
        &root,
        entry,
        &source,
        record.path.as_deref().ok_or("目标记录缺少路径。")?,
    )
}

#[tauri::command]
pub fn inbox_skip(workspace_path: String, inbox_id: String) -> AppResult<()> {
    let root = normalize_workspace_path_public(&workspace_path)?;
    let _guard = inbox_lock(&root)?;
    let mut entry = read_pending(&root, &inbox_id)?;
    entry.user_decision = "skipped".into();
    save_entry_json(&root, &entry)?;
    fs::remove_file(pending_path(&root, &inbox_id)?).map_err(stringify)
}

#[tauri::command]
pub fn inbox_list_processed(workspace_path: String, month: String) -> AppResult<Vec<InboxEntry>> {
    let root = normalize_workspace_path_public(&workspace_path)?;
    validate_name(&month)?;
    let dir = safe_join_relative(&root, &format!("inbox/processed/{month}"))?;
    Ok(read_entries_from_dir(&dir))
}

#[tauri::command]
pub fn inbox_read_file_bytes(
    workspace_path: String,
    inbox_id: String,
) -> AppResult<tauri::ipc::Response> {
    let root = normalize_workspace_path_public(&workspace_path)?;
    let entry = read_pending(&root, &inbox_id)?;
    if entry.source_file.size_bytes > 30 * 1024 * 1024 {
        return Err("文件超过 30 MB，请拆分后重试。".into());
    }
    let path = verified_source(&root, &entry)?;
    Ok(tauri::ipc::Response::new(
        fs::read(path).map_err(stringify)?,
    ))
}

#[tauri::command]
pub fn inbox_clear_all(workspace_path: String) -> AppResult<()> {
    let root = normalize_workspace_path_public(&workspace_path)?;
    let _guard = inbox_lock(&root)?;
    let pending = inbox_list_pending(workspace_path)?;
    let paths = pending
        .iter()
        .filter(|entry| entry.user_decision == "pending")
        .map(|entry| {
            Ok((
                pending_path(&root, &entry.id)?,
                verified_source(&root, entry)?,
            ))
        })
        .collect::<AppResult<Vec<_>>>()?;
    for (json, source) in paths {
        fs::remove_file(source).map_err(stringify)?;
        fs::remove_file(json).map_err(stringify)?;
    }
    Ok(())
}

#[tauri::command]
pub fn inbox_import_file_by_path(
    workspace_path: String,
    source_path: String,
) -> AppResult<InboxEntry> {
    let root = normalize_workspace_path_public(&workspace_path)?;
    let src = PathBuf::from(&source_path);
    if !src.is_file() {
        return Err(format!("源文件不存在：{source_path}"));
    }
    let name = src
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or("源文件名无效。")?
        .to_string();
    let mime = guess_mime_type(&name);
    import_source(
        &root,
        name,
        fs::metadata(&src).map_err(stringify)?.len(),
        mime,
        hash_file(&src, false)?,
        fs::File::open(src).map_err(stringify)?,
    )
}

#[tauri::command]
pub fn inbox_import_from_bytes(
    workspace_path: String,
    file_name: String,
    mime_type: String,
    file_bytes_base64: String,
) -> AppResult<InboxEntry> {
    use base64::Engine;
    let root = normalize_workspace_path_public(&workspace_path)?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(file_bytes_base64)
        .map_err(|e| format!("base64 解码失败：{e}"))?;
    import_source(
        &root,
        file_name,
        bytes.len() as u64,
        mime_type,
        format!("sha256:{:x}", Sha256::digest(&bytes)),
        bytes.as_slice(),
    )
}

/// 更新收件箱条目的 pipeline 结果
#[tauri::command]
pub fn inbox_update_pipeline(
    workspace_path: String,
    inbox_id: String,
    pipeline: Value,
) -> AppResult<()> {
    let root = normalize_workspace_path_public(&workspace_path)?;
    let _guard = inbox_lock(&root)?;
    let mut entry = read_pending(&root, &inbox_id)?;
    entry.pipeline = Some(pipeline);
    save_entry_json(&root, &entry)
}

#[tauri::command]
pub fn inbox_update_status(
    workspace_path: String,
    inbox_id: String,
    status: String,
    month: Option<String>,
) -> AppResult<Option<InboxEntry>> {
    if status == "skipped" {
        return inbox_skip(workspace_path, inbox_id).map(|_| None);
    }
    if status != "pending" {
        return Err("请通过新建或关联记录完成归档。".into());
    }
    let root = normalize_workspace_path_public(&workspace_path)?;
    let _guard = inbox_lock(&root)?;
    let Some(month) = month else {
        return read_pending(&root, &inbox_id).map(Some);
    };
    validate_name(&month)?;
    let pending = pending_path(&root, &inbox_id)?;
    let processed = safe_join_relative(&root, &format!("inbox/processed/{month}/{inbox_id}.json"))?;
    let mut entry: InboxEntry =
        serde_json::from_slice(&fs::read(&processed).map_err(stringify)?).map_err(stringify)?;
    if entry.id != inbox_id
        || entry.user_decision != "skipped"
        || processed_entry_path(&root, &entry) != processed
        || pending.try_exists().map_err(stringify)?
    {
        return Err("材料状态已变化，请刷新收件箱。".into());
    }
    verified_source(&root, &entry)?;
    entry.source_file.stored_path = source_relative(&entry.source_file.stored_path)?;
    entry.user_decision = "pending".into();
    save_entry_json(&root, &entry)?;
    if let Err(error) = fs::remove_file(processed) {
        fs::remove_file(pending).map_err(stringify)?;
        return Err(stringify(error));
    }
    Ok(Some(entry))
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine;
    use serde_json::json;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_workspace() -> PathBuf {
        static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let key = COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system time before unix epoch")
            .as_nanos();
        std::env::temp_dir().join(format!(
            "legalbiz-inbox-test-{}-{}-{key}",
            std::process::id(),
            nanos
        ))
    }

    fn setup() -> (PathBuf, String, InboxEntry) {
        let root = temp_workspace();
        crate::workspace::create_workspace_dirs(&root).unwrap();
        let path = root.to_string_lossy().to_string();
        let entry = inbox_import_from_bytes(
            path.clone(),
            "合同.txt".into(),
            "text/plain".into(),
            base64::engine::general_purpose::STANDARD.encode(b"sample"),
        )
        .unwrap();
        (root, path, entry)
    }

    #[test]
    fn skipped_survives_reopen_and_only_restores_verified_material() {
        let (root, path, entry) = setup();
        inbox_skip(path.clone(), entry.id.clone()).unwrap();
        inbox_clear_all(path.clone()).unwrap();
        let restored = || {
            inbox_update_status(
                path.clone(),
                entry.id.clone(),
                "pending".into(),
                Some(entry.created_at[..7].into()),
            )
        };
        assert_eq!(
            inbox_list_pending(path.clone()).unwrap()[0].user_decision,
            "skipped"
        );
        let src = root.join(&entry.source_file.stored_path);
        fs::write(&src, b"change").unwrap();
        assert!(restored().is_err());
        assert!(processed_entry_path(&root, &entry).exists());
        assert!(!pending_path(&root, &entry.id).unwrap().exists());
        fs::write(&src, b"sample").unwrap();
        assert_eq!(restored().unwrap().unwrap().user_decision, "pending");
        assert!(inbox_read_file_bytes(path.clone(), entry.id.clone()).is_ok());
        assert!(restored().is_err());
        assert_eq!(inbox_list_pending(path).unwrap().len(), 1);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn copied_workspace_never_touches_legacy_source() {
        let (source, _, old) = setup();
        let (copy, path, mut entry) = setup();
        assert_eq!(entry.source_file.stored_path, "inbox/sources/合同.txt");
        entry.source_file.stored_path = source
            .join(&old.source_file.stored_path)
            .to_string_lossy()
            .to_string();
        save_entry_json(&copy, &entry).unwrap();
        assert_eq!(
            source_relative(r"C:\Users\user\案件\inbox\sources\合同.txt").unwrap(),
            "inbox/sources/合同.txt"
        );
        assert!(source_relative("inbox/sources/../../config.json").is_err());
        assert_eq!(
            verified_source(&copy, &entry).unwrap(),
            copy.join("inbox/sources/合同.txt")
        );
        inbox_clear_all(path).unwrap();
        assert!(source.join(&old.source_file.stored_path).is_file());
        assert!(!copy.join("inbox/sources/合同.txt").exists());
        fs::remove_dir_all(source).unwrap();
        fs::remove_dir_all(copy).unwrap();
    }

    #[test]
    fn missing_or_changed_material_never_creates_record() {
        let (root, path, entry) = setup();
        let source = root.join(&entry.source_file.stored_path);
        let confirm = || {
            inbox_confirm_create(
                path.clone(),
                entry.id.clone(),
                "non_litigation".into(),
                json!({"title":"咨询"}).as_object().unwrap().clone(),
                String::new(),
            )
        };
        fs::write(&source, b"change").unwrap();
        assert!(confirm().unwrap_err().contains("校验"));
        fs::remove_file(source).unwrap();
        assert!(confirm().unwrap_err().contains("原件"));
        assert_eq!(inbox_list_pending(path).unwrap().len(), 1);
        assert!(crate::workspace::load_snapshot(&root)
            .unwrap()
            .records
            .is_empty());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn failed_status_write_reuses_record_and_attachment_after_restart() {
        let (root, path, entry) = setup();
        let blocker = processed_entry_path(&root, &entry)
            .parent()
            .unwrap()
            .to_owned();
        fs::write(&blocker, b"occupied").unwrap();
        let confirm = || {
            inbox_confirm_create(
                path.clone(),
                entry.id.clone(),
                "non_litigation".into(),
                json!({"title":"咨询"}).as_object().unwrap().clone(),
                String::new(),
            )
        };
        assert!(confirm().is_err());
        assert!(root.join(&entry.source_file.stored_path).exists());
        assert_eq!(
            crate::workspace::load_snapshot(&root)
                .unwrap()
                .records
                .len(),
            1
        );
        fs::remove_file(blocker).unwrap();
        let snapshot = confirm().unwrap();
        assert_eq!(snapshot.records.len(), 1);
        let dir = root
            .join(snapshot.records[0].path.as_ref().unwrap())
            .parent()
            .unwrap()
            .join("attachments");
        assert_eq!(fs::read_dir(dir).unwrap().count(), 1);
        assert!(confirm().is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn stale_note_edit_and_delete_are_rejected_and_external_metadata_survives() {
        use crate::notes::{note_delete, note_list, note_save, note_update};
        let (root, path, _) = setup();
        let note = note_save(
            path.clone(),
            "标题".into(),
            "原正文".into(),
            vec![],
            None,
            None,
        )
        .unwrap();
        let old = note_list(path.clone()).unwrap()[0].revision.clone();
        let file = root.join(&note);
        let raw = fs::read_to_string(&file)
            .unwrap()
            .replace("原正文", "外部正文")
            .replace("title:", "extra: 保留字段\ntitle:");
        fs::write(&file, &raw).unwrap();
        let trash = root.join(".legalbiz/trash/旧案件/notes");
        fs::create_dir_all(&trash).unwrap();
        fs::write(trash.join("note.md"), &raw).unwrap();
        let update = |rev| {
            note_update(
                path.clone(),
                note.clone(),
                String::new(),
                "新正文".into(),
                vec![],
                None,
                None,
                rev,
            )
        };
        assert!(update(None).is_err());
        assert!(update(Some(old.clone())).is_err());
        assert!(
            crate::notes::note_read_body(path.clone(), note.clone(), Some(old.clone())).is_err()
        );
        assert!(note_delete(path.clone(), note.clone(), Some(old)).is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), raw);
        let listed = note_list(path.clone()).unwrap();
        assert_eq!(listed.len(), 1);
        update(Some(listed[0].revision.clone())).unwrap();
        let text = fs::read_to_string(&file).unwrap();
        assert!(text.contains("标题") && text.contains("保留字段") && text.contains("新正文"));
        let rev = note_list(path.clone()).unwrap()[0].revision.clone();
        note_delete(path, note, Some(rev)).unwrap();
        assert!(!file.exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn notes_and_drafts_follow_actual_matter_across_years_and_do_not_overwrite() {
        use crate::notes::{note_save, note_update};
        let (root, path, _) = setup();
        let (target, id) = create_record_internal(
            &root,
            "non_litigation",
            json!({"title":"咨询","received_at":"2014-03-20"})
                .as_object()
                .unwrap()
                .clone(),
            String::new(),
        )
        .unwrap();
        let matter = target.parent().unwrap();
        assert!(matter.starts_with(root.join("matters/2014")));
        let note = note_save(
            path.clone(),
            "笔记".into(),
            "甲".into(),
            vec![],
            Some(id.clone()),
            Some("non_litigation".into()),
        )
        .unwrap();
        assert!(root.join(&note).starts_with(matter.join("notes")));
        let revision = crate::notes::note_list(path.clone()).unwrap()[0]
            .revision
            .clone();
        let note = note_update(
            path.clone(),
            note,
            "笔记".into(),
            "乙".into(),
            vec![],
            Some(id.clone()),
            Some("non_litigation".into()),
            Some(revision),
        )
        .unwrap();
        assert!(fs::read_to_string(root.join(&note)).unwrap().contains("乙"));
        let save = |data: &str| {
            crate::drafting::drafting_save_draft(
                path.clone(),
                base64::engine::general_purpose::STANDARD.encode(data),
                "同名/协议".into(),
                Some(id.clone()),
            )
            .unwrap()
        };
        let first = save("一");
        let second = save("二");
        assert_ne!(first, second);
        assert!(root.join(&first).starts_with(matter.join("drafts")));
        assert_eq!(fs::read_to_string(root.join(first)).unwrap(), "一");
        assert_eq!(fs::read_to_string(root.join(second)).unwrap(), "二");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn confirm_create_writes_record_to_target_module_and_processes_entry() {
        let root = temp_workspace();
        crate::workspace::create_workspace_dirs(&root).expect("create workspace dirs");
        let workspace_path = root.to_string_lossy().to_string();
        let file_bytes = "案号：(2026)沪0105民初1234号\n法院：上海市长宁区人民法院".as_bytes();
        let entry = inbox_import_from_bytes(
            workspace_path.clone(),
            "起诉状.txt".into(),
            "text/plain".into(),
            base64::engine::general_purpose::STANDARD.encode(file_bytes),
        )
        .expect("import inbox file");
        let processed_month = entry.created_at.chars().take(7).collect::<String>();
        let mut fields = Map::new();
        fields.insert("title".into(), json!("岚山科技诉北辰贸易服务合同纠纷"));
        fields.insert("case_number".into(), json!("(2026)沪0105民初1234号"));
        fields.insert("opened_at".into(), json!("2026-05-12"));

        let snapshot = inbox_confirm_create(
            workspace_path,
            entry.id.clone(),
            "litigation".into(),
            fields,
            "由智能收件箱确认创建。".into(),
        )
        .expect("confirm create");

        let record = snapshot
            .records
            .iter()
            .find(|record| {
                record.module == "litigation" && record.title == "岚山科技诉北辰贸易服务合同纠纷"
            })
            .expect("created litigation record appears in snapshot");
        let record_path = root.join(record.path.as_ref().expect("record path"));
        assert!(record_path.is_file());
        assert!(record_path
            .parent()
            .unwrap()
            .join("06待办与期限")
            .join("待整理清单.md")
            .is_file());
        assert!(record_path
            .parent()
            .unwrap()
            .join("attachments")
            .join("起诉状.txt")
            .is_file());
        assert!(!root
            .join("inbox/pending")
            .join(format!("{}.json", entry.id))
            .exists());
        assert!(root
            .join("inbox/processed")
            .join(processed_month)
            .join(format!("{}.json", entry.id))
            .is_file());

        let _ = fs::remove_dir_all(root);
    }
}
