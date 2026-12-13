use chrono::{Datelike, Local};
use serde::Serialize;
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use walkdir::WalkDir;

use crate::{
    config, AppResult, RecordSummary, WorkspaceConfig, WorkspaceDiagnostic, WorkspaceSnapshot,
};

pub fn load_snapshot(root: &Path) -> AppResult<WorkspaceSnapshot> {
    crate::record_index::reload(root)
}

pub fn record_by_id(root: &Path, id: &str) -> AppResult<RecordSummary> {
    crate::record_index::with_index(root, |index| {
        let record = index.by_id(id)?;
        let current = read_record(root, record.path.as_deref().unwrap_or_default())?;
        if current.id != id {
            return Err("记录编号已改变，请重读 MD 后重试。".into());
        }
        Ok(current)
    })
}

pub fn home_dir() -> Option<PathBuf> {
    if let Ok(value) = std::env::var("HOME") {
        if !value.is_empty() {
            return Some(PathBuf::from(value));
        }
    }
    if let Ok(value) = std::env::var("USERPROFILE") {
        if !value.is_empty() {
            return Some(PathBuf::from(value));
        }
    }
    None
}

pub fn normalize_workspace_path(workspace_path: &str) -> AppResult<PathBuf> {
    let trimmed = workspace_path.trim();
    if trimmed.is_empty() {
        return Err("请先选择本地工作区文件夹".into());
    }

    let expanded = if trimmed == "~" {
        home_dir().ok_or_else(|| "无法定位用户主目录".to_string())?
    } else if let Some(rest) = trimmed
        .strip_prefix("~/")
        .or_else(|| trimmed.strip_prefix("~\\"))
    {
        let home = home_dir().ok_or_else(|| "无法定位用户主目录".to_string())?;
        home.join(rest)
    } else {
        PathBuf::from(trimmed)
    };

    let absolute = if expanded.is_absolute() {
        expanded
    } else {
        std::env::current_dir().map_err(stringify)?.join(&expanded)
    };

    Ok(clean_path(&absolute))
}

fn clean_path(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::ParentDir => {
                out.pop();
            }
            Component::CurDir => {}
            other => out.push(other.as_os_str()),
        }
    }
    out
}

pub fn create_workspace_dirs(root: &Path) -> AppResult<()> {
    let dirs = [
        ".legalbiz",
        "clients",
        "contracts",
        "matters",
        "conflict-checks",
        "invoices",
        "calendar",
        "ledgers",
        "templates",
        ".legalbiz/templates/docx",
        "inbox",
        "inbox/pending",
        "inbox/sources",
        "inbox/processed",
        "notes",
    ];
    for dir in dirs {
        fs::create_dir_all(root.join(dir)).map_err(stringify)?;
    }
    Ok(())
}

pub fn is_initialized_workspace(root: &Path) -> bool {
    root.is_dir() && workspace_config_path(root).is_file()
}

pub fn workspace_config_path(root: &Path) -> PathBuf {
    root.join(".legalbiz").join("config.json")
}

pub fn read_or_create_config(root: &Path) -> AppResult<WorkspaceConfig> {
    read_or_create_config_with_diagnostic(root).map(|(config, _)| config)
}

/// 读取配置；当 config.json 损坏被重建时返回一条诊断信息，
/// 让用户知道自定义字段可能已丢失、备份在哪里。
pub fn read_or_create_config_with_diagnostic(
    root: &Path,
) -> AppResult<(WorkspaceConfig, Option<WorkspaceDiagnostic>)> {
    let config_path = workspace_config_path(root);
    if !config_path.exists() {
        write_json(&config_path, &config::default_config(root))?;
    }
    let raw = fs::read_to_string(&config_path).map_err(stringify)?;
    match serde_json::from_str::<WorkspaceConfig>(&raw) {
        Ok(mut cfg) => {
            if config::migrate_config(&mut cfg) {
                write_json(&config_path, &cfg)?;
            }
            Ok((cfg, None))
        }
        Err(error) => {
            let mut backup = config_path.with_extension("json.bak");
            if backup.exists() {
                backup = config_path.with_extension(format!(
                    "json.{}.bak",
                    Local::now().format("%Y%m%d-%H%M%S-%f")
                ));
            }
            // 先保留原文件，确认备份成功后才允许替换。
            atomic_write(&backup, &raw)?;
            let fresh = config::default_config(root);
            write_json(&config_path, &fresh)?;
            let diagnostic = WorkspaceDiagnostic {
                severity: "warning".into(),
                message: format!(
                    "工作区配置 config.json 解析失败（{}），已用默认配置重建；自定义字段设置可能丢失。原文件已备份为 {}，可手工修复后点“重读 MD”。",
                    error, relative_path(root, &backup)
                ),
                path: Some(".legalbiz/config.json".into()),
            };
            Ok((fresh, Some(diagnostic)))
        }
    }
}

pub fn write_json<T: Serialize>(path: &Path, value: &T) -> AppResult<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(stringify)?;
    }
    let raw = serde_json::to_string_pretty(value).map_err(stringify)?;
    atomic_write(path, raw)
}

/// 同目录写入后原子替换，避免中途失败截断原文。
pub fn atomic_write(path: &Path, data: impl AsRef<[u8]>) -> AppResult<()> {
    static SERIAL: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let temp = path.with_file_name(format!(
        ".legalbiz-{}-{}.tmp",
        std::process::id(),
        SERIAL.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
    ));
    let mut file = fs::File::create_new(&temp).map_err(stringify)?;
    let result = (|| -> std::io::Result<()> {
        if let Ok(meta) = fs::metadata(path) {
            file.set_permissions(meta.permissions())?;
        }
        file.write_all(data.as_ref())?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result.map_err(stringify)
}

pub fn scan_records(
    root: &Path,
    mut visit: impl FnMut(&Path) -> AppResult<()>,
) -> Vec<WorkspaceDiagnostic> {
    let mut diagnostics = Vec::new();
    for entry in WalkDir::new(root)
        .max_depth(6)
        .into_iter()
        .filter_entry(|entry| {
            !entry
                .path()
                .strip_prefix(root)
                .unwrap_or(entry.path())
                .components()
                .any(|part| {
                    matches!(
                        part.as_os_str().to_str(),
                        Some(".legalbiz")
                            | Some("ledgers")
                            | Some("templates")
                            | Some("inbox")
                            | Some("notes")
                            | Some("attachments")
                    ) || part.as_os_str().to_string_lossy().ends_with("-attachments")
                })
        })
    {
        let entry = match entry {
            Ok(entry) => entry,
            Err(error) => {
                if let Some(path) = error.path() {
                    if is_in_business_root(root, path) {
                        diagnostics.push(record_diagnostic(
                            root,
                            path,
                            format!("读取工作区文件失败：{}", error),
                        ));
                    }
                }
                continue;
            }
        };
        if !entry.file_type().is_file() {
            continue;
        }
        if entry.path().extension().and_then(|ext| ext.to_str()) != Some("md") {
            continue;
        }
        if entry.file_name() == "README.md" {
            continue;
        }
        if is_standard_record_path(root, entry.path()) {
            if let Err(message) = visit(entry.path()) {
                diagnostics.push(record_diagnostic(root, entry.path(), message));
            }
        } else if entry.depth() <= 4
            && has_business_header(entry.path())
            // 已登记或已解除链接的项目文件夹不算“放错位置”。
            && !crate::projects::is_managed_path(root, entry.path())
        {
            diagnostics.push(record_diagnostic(root, entry.path(),
                "此 Markdown 含业务编号和模块，但不在标准记录位置，未计入台账。请核对原件和所属目录后重读 MD。"));
        }
    }
    diagnostics.sort_by(|a, b| a.path.cmp(&b.path));
    diagnostics
}

fn has_business_header(path: &Path) -> bool {
    use std::io::Read;
    let Ok(file) = fs::File::open(path) else {
        return false;
    };
    let mut text = Vec::new();
    if file.take(64 * 1024).read_to_end(&mut text).is_err() {
        return false;
    }
    let raw = String::from_utf8_lossy(&text);
    let Some((header, _)) = split_frontmatter(&raw) else {
        return false;
    };
    let Ok(fields) = serde_yaml::from_str::<Value>(header) else {
        return false;
    };
    fields
        .get("id")
        .and_then(Value::as_str)
        .is_some_and(|id| !id.trim().is_empty())
        && matches!(
            fields.get("module").and_then(Value::as_str),
            Some(
                "client"
                    | "service_contract"
                    | "litigation"
                    | "non_litigation"
                    | "invoice"
                    | "conflict_check"
                    | "calendar_event"
            )
        )
}

pub fn read_record(root: &Path, relative: &str) -> AppResult<RecordSummary> {
    let path = safe_join_relative(root, relative)?;
    if !is_standard_record_path(root, &path) && !crate::projects::is_linked_file(root, &path) {
        return Err("请选择标准工作区内的业务记录。".into());
    }
    let raw = fs::read_to_string(&path).map_err(stringify)?;
    parse_record(root, &path, &raw, relative)
}

/// key 是这条记录的路径键（工作区相对路径或 `@id/…`），由调用方明确给出，
/// 避免工作区外的文件回退成绝对路径字符串。
pub fn parse_record(root: &Path, path: &Path, raw: &str, key: &str) -> AppResult<RecordSummary> {
    let (frontmatter, body) =
        split_frontmatter(raw).ok_or("缺少或未闭合 YAML frontmatter，记录未被读取。")?;
    let value: Value = serde_yaml::from_str(frontmatter)
        .map_err(|error| format!("YAML frontmatter 解析失败：{}", error))?;
    let map = value
        .as_object()
        .ok_or("YAML frontmatter 必须是键值对象，记录未被读取。")?;
    let fields = map.clone();
    let module = fields
        .get("module")
        .and_then(Value::as_str)
        .map(String::from)
        .unwrap_or_else(|| {
            crate::projects::module_for_key(root, key)
                .unwrap_or_else(|| infer_module_from_path(Path::new(key)))
        });
    let id = fields
        .get("id")
        .and_then(Value::as_str)
        .map(String::from)
        .unwrap_or_else(|| {
            let id_path = if path.ends_with("index.md") {
                path.parent().unwrap_or(path)
            } else {
                path
            };
            id_path
                .file_stem()
                .unwrap_or_default()
                .to_string_lossy()
                .to_string()
        });
    let title = title_from_fields(&fields, &id);
    let status = status_from_fields(&fields);
    let date = date_from_fields(&fields);
    let relative = key.to_string();

    Ok(RecordSummary {
        id,
        module,
        title,
        status,
        date: Some(date),
        path: Some(relative),
        fields,
        body: Some(body.trim().to_string()),
        revision: Some(format!("{:x}", Sha256::digest(raw.as_bytes()))),
    })
}

fn record_diagnostic(root: &Path, path: &Path, message: impl Into<String>) -> WorkspaceDiagnostic {
    WorkspaceDiagnostic {
        severity: "warning".into(),
        message: message.into(),
        path: Some(relative_path(root, path)),
    }
}

/// 路径 → 工作区相对键。已登记的项目文件夹优先映射成 `@id/…`，
/// 这样工作区内的登记文件夹和外部文件夹用同一套键。
pub fn relative_path(root: &Path, path: &Path) -> String {
    if let Some(key) = crate::projects::linked_key(root, path) {
        return key;
    }
    // 记录键跨平台统一用 `/` 分隔。
    path.strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

fn relative_segments(root: &Path, path: &Path) -> Vec<String> {
    path.strip_prefix(root)
        .unwrap_or(path)
        .components()
        .filter_map(|part| part.as_os_str().to_str().map(String::from))
        .collect()
}

fn is_in_business_root(root: &Path, path: &Path) -> bool {
    matches!(
        relative_segments(root, path).first().map(String::as_str),
        Some("clients")
            | Some("contracts")
            | Some("matters")
            | Some("conflict-checks")
            | Some("invoices")
            | Some("calendar")
    )
}

pub fn is_standard_record_path(root: &Path, path: &Path) -> bool {
    let segments = relative_segments(root, path);
    match segments.as_slice() {
        [root_dir, _, file] if root_dir == "clients" || root_dir == "contracts" => {
            file == "index.md"
        }
        [root_dir, _, _, file] if root_dir == "matters" => file == "index.md",
        [root_dir, _, file]
            if root_dir == "conflict-checks"
                || root_dir == "invoices"
                || root_dir == "calendar" =>
        {
            file != "index.md" && file.ends_with(".md")
        }
        _ => false,
    }
}

pub fn safe_join_relative(root: &Path, relative: &str) -> AppResult<PathBuf> {
    let path = Path::new(relative);
    if path.is_absolute()
        || path.components().any(|part| {
            matches!(
                part,
                Component::ParentDir | Component::Prefix(_) | Component::RootDir
            )
        })
    {
        return Err("只能访问工作区内的相对路径。".into());
    }
    // `@id/…` 指向登记过的项目文件夹：文件留在原地，位置记在登记表里。
    let mut parts = path.components();
    let mut joined = match parts.next() {
        Some(first) => {
            let name = first.as_os_str().to_string_lossy();
            if let Some(link_id) = name.strip_prefix('@') {
                let dir = crate::projects::link_dir(root, link_id)?;
                if dir.is_symlink() {
                    return Err("项目文件夹不能是符号链接。".into());
                }
                dir
            } else {
                let mut joined = root.to_path_buf();
                joined.push(first);
                if joined.is_symlink() {
                    return Err("请勿通过符号链接访问工作区记录。".into());
                }
                joined
            }
        }
        None => root.to_path_buf(),
    };
    for part in parts {
        joined.push(part);
        if joined.is_symlink() {
            return Err("请勿通过符号链接访问工作区记录。".into());
        }
    }
    Ok(joined)
}

pub fn split_frontmatter(raw: &str) -> Option<(&str, &str)> {
    let normalized = raw.strip_prefix('\u{feff}').unwrap_or(raw);
    let trimmed = normalized
        .strip_prefix("---\r\n")
        .or_else(|| normalized.strip_prefix("---\n"))?;
    if let Some(end) = trimmed.find("\n---\n") {
        return Some((&trimmed[..end], &trimmed[end + 5..]));
    }
    if let Some(end) = trimmed.find("\r\n---\r\n") {
        return Some((&trimmed[..end], &trimmed[end + 7..]));
    }
    None
}

pub fn render_markdown(fields: &Map<String, Value>, body: &str) -> AppResult<String> {
    let yaml = serde_yaml::to_string(fields).map_err(stringify)?;
    Ok(format!("---\n{}---\n\n{}\n", yaml, body.trim()))
}

pub fn record_path(root: &Path, module_key: &str, year: &str, id: &str) -> AppResult<PathBuf> {
    let path = match module_key {
        "client" => root.join("clients").join(id).join("index.md"),
        "service_contract" => root.join("contracts").join(id).join("index.md"),
        "litigation" | "non_litigation" => {
            root.join("matters").join(year).join(id).join("index.md")
        }
        "conflict_check" => root
            .join("conflict-checks")
            .join(year)
            .join(format!("{}.md", id)),
        "invoice" => root.join("invoices").join(year).join(format!("{}.md", id)),
        "calendar_event" => root.join("calendar").join(year).join(format!("{}.md", id)),
        _ => return Err(format!("未知模块：{}", module_key)),
    };
    Ok(path)
}

pub fn record_year(fields: &Map<String, Value>) -> String {
    date_from_fields(fields)
        .split('-')
        .next()
        .map(String::from)
        .unwrap_or_else(|| Local::now().year().to_string())
}

fn infer_module_from_path(path: &Path) -> String {
    let segments: Vec<String> = path
        .components()
        .filter_map(|part| part.as_os_str().to_str().map(String::from))
        .collect();
    if segments.iter().any(|s| s == "clients") {
        "client"
    } else if segments.iter().any(|s| s == "contracts") {
        "service_contract"
    } else if segments.iter().any(|s| s == "conflict-checks") {
        "conflict_check"
    } else if segments.iter().any(|s| s == "invoices") {
        "invoice"
    } else if segments.iter().any(|s| s == "calendar") {
        "calendar_event"
    } else {
        "litigation"
    }
    .to_string()
}

pub fn title_from_fields(fields: &Map<String, Value>, fallback: &str) -> String {
    ["title", "name", "contract_title", "client_name"]
        .iter()
        .filter_map(|key| fields.get(*key).and_then(Value::as_str))
        .find(|value| !value.trim().is_empty())
        .map(String::from)
        .unwrap_or_else(|| fallback.to_string())
}

fn status_from_fields(fields: &Map<String, Value>) -> Option<String> {
    ["status", "invoice_status", "conclusion"]
        .iter()
        .filter_map(|key| fields.get(*key).and_then(Value::as_str))
        .find(|value| !value.trim().is_empty())
        .map(String::from)
}

pub fn date_from_fields(fields: &Map<String, Value>) -> String {
    [
        "date",
        "opened_at",
        "received_at",
        "sign_date",
        "check_date",
        "invoice_date",
        "created_at",
        "hearing_date",
        "next_task_due",
        "delivery_deadline",
        "limitation_deadline",
    ]
    .iter()
    .filter_map(|key| fields.get(*key).and_then(Value::as_str))
    .map(str::trim)
    .find(|value| value.len() >= 7)
    .map(|value| value.chars().take(10).collect())
    .unwrap_or_else(|| Local::now().date_naive().to_string())
}

pub fn value_to_string(value: &Value) -> String {
    match value {
        Value::Null => String::new(),
        Value::String(text) => text.clone(),
        Value::Bool(flag) => flag.to_string(),
        Value::Number(number) => number.to_string(),
        Value::Array(items) => items
            .iter()
            .map(value_to_string)
            .collect::<Vec<_>>()
            .join("、"),
        Value::Object(_) => serde_json::to_string(value).unwrap_or_default(),
    }
}

pub fn escape_table(value: &str) -> String {
    value.replace('|', "\\|").replace('\n', " ")
}

pub fn stringify(error: impl std::fmt::Display) -> String {
    error.to_string()
}
