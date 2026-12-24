//! 项目文件夹：一个项目就是一个文件夹，档案是文件夹里的 index.md。
//! matters 下的标准位置由索引自动发现；其余位置登记在 .legalbiz/projects.json，
//! 文件留在原地、只记住位置，记录路径统一写成 `@<链接号>/…`。
use chrono::Local;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use walkdir::WalkDir;

use crate::record_index::Index;
use crate::records::RecordChanges;
use crate::workspace::{
    atomic_write, is_standard_record_path, parse_record, record_year, relative_path,
    render_markdown, safe_join_relative, split_frontmatter, stringify, value_to_string, write_json,
};
use crate::{normalize_workspace_path_public, AppResult};

const REGISTRY_FILE: &str = ".legalbiz/projects.json";
const UNDO_DIR: &str = ".legalbiz/undo";
pub(crate) const PROJECT_MODULES: [&str; 2] = ["litigation", "non_litigation"];
/// 新建诉讼项目自带的卷宗目录；判断“文件夹里是否还有别的子项目”时不计入。
const CASE_DIRS: [&str; 11] = [
    "01案件总表",
    "02程序进展",
    "03案件材料",
    "04工作产出",
    "05沟通记录",
    "06待办与期限",
    "07归档区",
    "notes",
    "attachments",
    "events",
    "drafts",
];
/// 工作区自身的业务目录名，不能登记为项目。
const BUSINESS_ROOTS: [&str; 10] = [
    "clients",
    "contracts",
    "matters",
    "conflict-checks",
    "invoices",
    "calendar",
    "ledgers",
    "templates",
    "inbox",
    "notes",
];

// ---------------------------------------------------------------------------
// 登记表
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectLink {
    pub id: String,
    pub dir: String,
    pub module: String,
    pub name: String,
    #[serde(default)]
    pub added_at: String,
    #[serde(default)]
    pub record_id: Option<String>,
}

impl ProjectLink {
    pub fn path(&self) -> &Path {
        Path::new(&self.dir)
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Registry {
    #[serde(default)]
    next_id: u64,
    #[serde(default)]
    pub links: Vec<ProjectLink>,
    /// 解除过链接的工作区内文件夹：里面的业务 Markdown 不再提示“不在标准位置”。
    #[serde(default)]
    retired: Vec<String>,
}

impl Registry {
    pub fn find(&self, id: &str) -> Option<&ProjectLink> {
        self.links.iter().find(|link| link.id == id)
    }

    pub(crate) fn find_mut(&mut self, id: &str) -> Option<&mut ProjectLink> {
        self.links.iter_mut().find(|link| link.id == id)
    }
}

/// 文件夹身份优先按字节比较；大小写或 /var → /private/var 这类差异退回真实路径比较。
pub(crate) fn same_dir(a: &Path, b: &Path) -> Option<bool> {
    if a == b {
        return Some(true);
    }
    match (a.canonicalize(), b.canonicalize()) {
        (Ok(a), Ok(b)) => Some(a == b),
        _ => None,
    }
}

pub fn registry_path(root: &Path) -> AppResult<PathBuf> {
    safe_join_relative(root, REGISTRY_FILE)
}

/// 读登记表。没有文件就是还没有登记过；文件损坏时明确报错，不去猜。
pub fn load(root: &Path) -> AppResult<Registry> {
    let raw = match fs::read_to_string(registry_path(root)?) {
        Ok(raw) => raw,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(Registry::default())
        }
        Err(error) => return Err(stringify(error)),
    };
    let mut registry: Registry = serde_json::from_str(&raw).map_err(|error| {
        format!(
            "项目登记文件 {} 无法解析（{}）。请修正后重试，期间未改动任何项目文件。",
            REGISTRY_FILE, error
        )
    })?;
    // 手工编辑过的登记表可能缺少流水号，按现有链接补齐，避免重复编号。
    registry.next_id = registry
        .links
        .iter()
        .filter_map(|link| {
            link.id
                .strip_prefix('p')
                .and_then(|n| n.parse::<u64>().ok())
        })
        .fold(registry.next_id, u64::max);
    Ok(registry)
}

fn save(root: &Path, registry: &Registry) -> AppResult<()> {
    write_json(&registry_path(root)?, registry)
}

fn now_iso() -> String {
    Local::now().format("%Y-%m-%dT%H:%M:%S").to_string()
}

fn folder_name(dir: &Path) -> String {
    dir.file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("未命名项目")
        .to_string()
}

fn field_filled(fields: &Map<String, Value>, key: &str) -> bool {
    fields
        .get(key)
        .is_some_and(|value| !value_to_string(value).trim().is_empty())
}

/// 登记一个文件夹；已经在登记表里时更新类型和名称，不重复登记。
fn register(
    root: &Path,
    registry: &mut Registry,
    dir: &Path,
    module: &str,
) -> AppResult<ProjectLink> {
    validate_link_dir(root, dir)?;
    if let Some(position) = registry
        .links
        .iter()
        .position(|link| same_dir(link.path(), dir).unwrap_or(false))
    {
        registry.retained_retired(dir);
        let link = &mut registry.links[position];
        link.module = module.to_string();
        link.name = folder_name(dir);
        return Ok(link.clone());
    }
    registry.next_id += 1;
    let link = ProjectLink {
        id: format!("p{}", registry.next_id),
        dir: dir.to_string_lossy().to_string(),
        module: module.to_string(),
        name: folder_name(dir),
        added_at: now_iso(),
        record_id: None,
    };
    registry.links.push(link.clone());
    Ok(link)
}

impl Registry {
    fn retained_retired(&mut self, dir: &Path) {
        self.retired
            .retain(|item| same_dir(Path::new(item), dir) != Some(true));
    }
}

fn validate_link_dir(root: &Path, dir: &Path) -> AppResult<()> {
    if !dir.is_absolute() {
        return Err("项目文件夹必须是有明确位置的文件夹。".into());
    }
    if !dir.is_dir() {
        return Err(format!("文件夹不存在：{}", dir.display()));
    }
    if dir == root {
        return Err("不能把工作区本身添加为项目，请选择里面的具体文件夹。".into());
    }
    if root.starts_with(dir) {
        return Err("这个文件夹包含工作区本身，请选择具体的项目文件夹。".into());
    }
    let relative = dir.strip_prefix(root).ok();
    if relative.is_some_and(|relative| relative.components().count() == 1)
        && dir
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| BUSINESS_ROOTS.contains(&name))
    {
        return Err("这个文件夹是工作区的业务目录，里面存放着各类记录，不能登记为项目。".into());
    }
    if relative.is_some_and(|relative| relative.components().count() == 2)
        && dir
            .parent()
            .is_some_and(|parent| parent == root.join("matters"))
    {
        return Err("这是 matters 下的分类文件夹，请选择里面的具体项目文件夹。".into());
    }
    if is_standard_record_path(root, &dir.join("index.md")) {
        return Err("matters 下的项目会自动识别，不需要登记。".into());
    }
    Ok(())
}

/// 解除链接：只改登记表；工作区内的文件夹记入 retired，避免残留的提示。
pub(crate) fn remove_link(root: &Path, id: &str) -> AppResult<()> {
    let mut registry = load(root)?;
    let position = registry
        .links
        .iter()
        .position(|link| link.id == id)
        .ok_or_else(|| format!("项目链接 {} 不存在。", id))?;
    let link = registry.links.remove(position);
    if link.path().starts_with(root) {
        registry.retired.push(link.dir.clone());
    }
    save(root, &registry)
}

// ---------------------------------------------------------------------------
// 路径键：`@<链接号>/…` 与真实位置互转
// ---------------------------------------------------------------------------

pub(crate) fn is_link_key(key: &str) -> bool {
    key.starts_with('@') && key.contains('/')
}

pub(crate) fn link_dir(root: &Path, id: &str) -> AppResult<PathBuf> {
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err("项目链接编号无效。".into());
    }
    load(root)?
        .find(id)
        .map(|link| link.path().to_path_buf())
        .ok_or_else(|| {
            format!(
                "找不到已登记的项目（{}）。它可能已被移除，请重读工作区后再试。",
                id
            )
        })
}

fn format_key(id: &str, rest: &Path) -> String {
    format!("@{}/{}", id, rest.to_string_lossy()).replace('\\', "/")
}

/// 绝对路径 → `@id/…` 键；不在任何登记文件夹里时返回 None。
pub(crate) fn linked_key(root: &Path, path: &Path) -> Option<String> {
    let registry = load(root).ok()?;
    for link in &registry.links {
        let dir = link.path();
        if let Ok(rest) = path.strip_prefix(dir) {
            return Some(format_key(&link.id, rest));
        }
        if let (Ok(actual), Ok(registered)) = (path.canonicalize(), dir.canonicalize()) {
            if let Ok(rest) = actual.strip_prefix(&registered) {
                return Some(format_key(&link.id, rest));
            }
        }
    }
    None
}

pub(crate) fn is_linked_file(root: &Path, path: &Path) -> bool {
    linked_key(root, path).is_some()
}

/// `@` 键 → 项目类型；用于档案缺少 module 字段时的兜底。
pub(crate) fn module_for_key(root: &Path, key: &str) -> Option<String> {
    let id = key.strip_prefix('@')?.split('/').next()?;
    load(root).ok()?.find(id).map(|link| link.module.clone())
}

/// 工作区扫描时用：已登记或已解除链接的文件夹里的业务 Markdown 不提示“不在标准位置”。
pub(crate) fn is_managed_path(root: &Path, path: &Path) -> bool {
    if linked_key(root, path).is_some() {
        return true;
    }
    let Ok(registry) = load(root) else {
        return false;
    };
    registry.retired.iter().any(|dir| {
        let dir = Path::new(dir);
        if path.strip_prefix(dir).is_ok() {
            return true;
        }
        match (path.canonicalize(), dir.canonicalize()) {
            (Ok(actual), Ok(registered)) => actual.strip_prefix(&registered).is_ok(),
            _ => false,
        }
    })
}

// ---------------------------------------------------------------------------
// 查看
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderInfo {
    pub dir: String,
    pub name: String,
    pub inside_workspace: bool,
    pub standard_location: bool,
    pub has_index: bool,
    /// none | ready | needs_fields | invalid
    pub index_state: String,
    pub existing_record: Option<String>,
    pub existing_link: Option<String>,
    pub child_folders: usize,
    pub file_count: usize,
}

fn index_state(path: &Path) -> (bool, String) {
    let Ok(raw) = fs::read_to_string(path) else {
        return (false, "none".into());
    };
    let Some((frontmatter, _)) = split_frontmatter(&raw) else {
        return (true, "needs_fields".into());
    };
    let Ok(value) = serde_yaml::from_str::<Value>(frontmatter) else {
        return (true, "invalid".into());
    };
    let Some(fields) = value.as_object() else {
        return (true, "invalid".into());
    };
    let filled = |key: &str| {
        fields
            .get(key)
            .is_some_and(|value| !value_to_string(value).trim().is_empty())
    };
    if filled("id") && filled("module") && filled("title") {
        (true, "ready".into())
    } else {
        (true, "needs_fields".into())
    }
}

fn list_folder(dir: &Path) -> (Vec<PathBuf>, usize) {
    let mut folders = Vec::new();
    let mut files = 0;
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            let Some(name) = entry.file_name().into_string().ok() else {
                continue;
            };
            if name.starts_with('.') {
                continue;
            }
            if kind.is_dir() {
                if !CASE_DIRS.contains(&name.as_str()) {
                    folders.push(entry.path());
                }
            } else if kind.is_file() {
                files += 1;
            }
        }
    }
    folders.sort();
    (folders, files)
}

fn inspect_one(root: &Path, registry: &Registry, index: &Index, dir: &Path) -> FolderInfo {
    let index_path = dir.join("index.md");
    let (has_index, state) = index_state(&index_path);
    let standard = is_standard_record_path(root, &index_path);
    let link = registry
        .links
        .iter()
        .find(|link| same_dir(link.path(), dir).unwrap_or(false));
    let key = if standard {
        Some(relative_path(root, &index_path))
    } else {
        link.map(|link| format!("@{}/index.md", link.id))
    };
    let existing_record = key.as_ref().and_then(|key| {
        index
            .records()
            .find(|record| record.path.as_deref() == Some(key.as_str()))
            .map(|record| record.path.clone().unwrap_or_else(|| key.clone()))
    });
    let (folders, files) = list_folder(dir);
    FolderInfo {
        name: folder_name(dir),
        inside_workspace: dir.starts_with(root),
        standard_location: standard,
        has_index,
        index_state: state,
        existing_record,
        existing_link: link.map(|link| link.id.clone()),
        child_folders: folders.len(),
        file_count: files,
        dir: dir.to_string_lossy().to_string(),
    }
}

#[tauri::command]
pub fn inspect_project_folder(workspace_path: String, dir: String) -> AppResult<FolderInfo> {
    let root = normalize_workspace_path_public(&workspace_path)?;
    let dir = normalize_workspace_path_public(&dir)?;
    if !dir.is_dir() {
        return Err(format!("文件夹不存在：{}", dir.display()));
    }
    let registry = load(&root)?;
    crate::record_index::with_index(&root, |index| {
        Ok(inspect_one(&root, &registry, index, &dir))
    })
}

// ---------------------------------------------------------------------------
// 添加 / 新建 / 建档
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectResult {
    /// created | adopted | ready | exists
    pub outcome: String,
    pub path: String,
    pub dir: String,
    pub linked: bool,
    pub undo_token: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AddProjectResult {
    pub items: Vec<ProjectResult>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub skipped: Vec<String>,
    pub changes: RecordChanges,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnsureResult {
    pub result: ProjectResult,
    pub changes: RecordChanges,
}

fn empty_changes() -> RecordChanges {
    RecordChanges {
        upserted: Vec::new(),
        removed: Vec::new(),
        diagnostics: Vec::new(),
        trash_id: None,
    }
}

fn extend_changes(target: &mut RecordChanges, more: RecordChanges) {
    target.upserted.extend(more.upserted);
    target.removed.extend(more.removed);
    target.diagnostics.extend(more.diagnostics);
    if target.trash_id.is_none() {
        target.trash_id = more.trash_id;
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct FileStamp {
    name: String,
    sha: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct JournalEntry {
    /// 记录路径键（`@id/index.md` 或工作区相对路径）。
    path: String,
    record_id: String,
    before: Option<String>,
    after: String,
    /// 建档时一并创建的子目录（键），撤销时只在为空时移除。
    created_dirs: Vec<String>,
    /// 新建文件夹模式下，建档完成后文件夹内全部文件的指纹。
    file_stamps: Vec<FileStamp>,
    created_folder: Option<String>,
    link_id: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Journal {
    operation: String,
    created_at: String,
    entries: Vec<JournalEntry>,
}

fn hash_file(path: &Path) -> AppResult<String> {
    let bytes = fs::read(path).map_err(stringify)?;
    Ok(format!("{:x}", Sha256::digest(&bytes)))
}

fn hash_dir(dir: &Path) -> AppResult<Vec<FileStamp>> {
    let mut stamps = Vec::new();
    for entry in WalkDir::new(dir).min_depth(1) {
        let entry = entry.map_err(stringify)?;
        if !entry.file_type().is_file() {
            continue;
        }
        let name = entry
            .path()
            .strip_prefix(dir)
            .map_err(stringify)?
            .to_string_lossy()
            .replace('\\', "/");
        stamps.push(FileStamp {
            name,
            sha: hash_file(entry.path())?,
        });
    }
    stamps.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(stamps)
}

fn write_journal(
    root: &Path,
    operation: &str,
    entries: Vec<JournalEntry>,
) -> AppResult<Option<String>> {
    if entries.is_empty() {
        return Ok(None);
    }
    static SERIAL: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let token = format!(
        "{}-{}",
        Local::now().format("%Y%m%d-%H%M%S-%f"),
        SERIAL.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
    );
    let path = safe_join_relative(root, &format!("{}/{}.json", UNDO_DIR, token))?;
    write_json(
        &path,
        &Journal {
            operation: operation.to_string(),
            created_at: now_iso(),
            entries,
        },
    )?;
    Ok(Some(token))
}

fn note_dirs_for(key: &str) -> Vec<String> {
    let prefix = key.trim_end_matches("/index.md");
    ["notes", "attachments", "events"]
        .into_iter()
        .map(|dir| format!("{}/{}", prefix, dir))
        .collect()
}

fn check_archive(
    folder: &Path,
    module: &str,
    index: &Index,
    current: Option<&str>,
) -> AppResult<Option<String>> {
    let path = folder.join("index.md");
    if path.is_symlink() {
        return Err("项目档案不能是符号链接。".into());
    }
    if !path.try_exists().map_err(stringify)? {
        return Ok(None);
    }
    let raw = fs::read_to_string(path).map_err(stringify)?;
    let Some((header, _)) = split_frontmatter(&raw) else {
        if raw.trim_start_matches('\u{feff}').lines().next() == Some("---") {
            return Err("档案头未闭合，请先修复原件。".into());
        }
        return Ok(None);
    };
    let fields: Map<String, Value> = serde_yaml::from_str(header).map_err(stringify)?;
    for key in ["id", "module", "title"] {
        if fields
            .get(key)
            .is_some_and(|v| !v.is_string() && !v.is_null())
        {
            return Err(format!("档案字段 {key} 必须是文本。"));
        }
    }
    if field_filled(&fields, "module") && fields["module"] != module {
        return Err("原档案模块与所选项目类型不符。".into());
    }
    let id = fields
        .get("id")
        .and_then(Value::as_str)
        .filter(|v| !v.trim().is_empty());
    if let Some(id) = id {
        if index
            .records()
            .any(|r| r.id == id && r.path.as_deref() != current)
        {
            return Err(format!("项目编号 {id} 已存在，未登记或改写档案。"));
        }
    }
    Ok(id.map(str::to_owned))
}

fn remember_link(root: &Path, link_id: Option<&str>, record_id: &str) -> AppResult<()> {
    if let Some(id) = link_id {
        let mut registry = load(root)?;
        let link = registry.find_mut(id).ok_or("找不到项目链接。")?;
        link.record_id = Some(record_id.to_owned());
        save(root, &registry)?;
    }
    Ok(())
}

/// 单个文件夹的建档主流程。
fn add_one(
    root: &Path,
    folder: &Path,
    module: &str,
    title: Option<&str>,
    skeleton: bool,
) -> AppResult<(ProjectResult, RecordChanges, Option<JournalEntry>)> {
    let registry = load(root)?;
    let info = crate::record_index::with_index(root, |index| {
        Ok(inspect_one(root, &registry, index, folder))
    })?;
    if let Some(path) = &info.existing_record {
        return Ok((
            ProjectResult {
                outcome: "exists".into(),
                path: path.clone(),
                dir: folder.to_string_lossy().to_string(),
                linked: info.existing_link.is_some(),
                undo_token: None,
            },
            empty_changes(),
            None,
        ));
    }
    if folder.starts_with(root)
        && info.standard_location
        && !folder.starts_with(root.join("matters"))
    {
        return Err("客户或合同目录不能作为项目添加。".into());
    }
    let checked_id =
        crate::record_index::with_index(root, |index| check_archive(folder, module, index, None))?;
    if let Some(link) = registry
        .links
        .iter()
        .find(|link| Some(&link.id) == info.existing_link.as_ref())
    {
        if link.module != module || (link.record_id.is_some() && link.record_id != checked_id) {
            return Err("登记项目与当前档案不一致，请先在设置中重新定位原项目。".into());
        }
    }
    if info.index_state == "ready" {
        // 档案完整：登记后收进索引即可，不改文件。
        let link_id = if info.standard_location {
            None
        } else {
            let mut registry = registry;
            let link = register(root, &mut registry, folder, module)?;
            registry.find_mut(&link.id).unwrap().record_id = checked_id;
            save(root, &registry)?;
            Some(link.id)
        };
        let key = match &link_id {
            Some(link_id) => format!("@{}/index.md", link_id),
            None => relative_path(root, &folder.join("index.md")),
        };
        let changes = crate::records::write_locked(root, |index| {
            let path = safe_join_relative(root, &key)?;
            let raw = fs::read_to_string(&path).map_err(stringify)?;
            let record = parse_record(root, &path, &raw, &key)?;
            if index
                .records()
                .any(|r| r.id == record.id && r.path != record.path)
                || record.module != module
            {
                return Err("项目档案已变化或编号重复。".into());
            }
            Ok(index.apply(vec![record], vec![]))
        })?;
        return Ok((
            ProjectResult {
                outcome: "ready".into(),
                path: key,
                dir: folder.to_string_lossy().to_string(),
                linked: link_id.is_some(),
                undo_token: None,
            },
            changes,
            None,
        ));
    }
    let link_id = if info.standard_location {
        None
    } else {
        let mut registry = registry;
        let link = register(root, &mut registry, folder, module)?;
        save(root, &registry)?;
        Some(link.id)
    };
    let name = title
        .filter(|title| !title.trim().is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| info.name.clone());
    if info.has_index {
        let (result, changes, entry) =
            adopt_index(root, folder, module, &name, link_id.as_deref())?;
        remember_link(root, link_id.as_deref(), &entry.record_id)?;
        return Ok((result, changes, Some(entry)));
    }
    let mut fields = Map::new();
    fields.insert("title".into(), Value::String(name.clone()));
    let changes = crate::records::create_at(
        root,
        module,
        fields,
        template_body(root, &name),
        Some(folder),
        skeleton,
    )?;
    let record = &changes.upserted[0];
    remember_link(root, link_id.as_deref(), &record.id)?;
    let path = record.path.clone().unwrap_or_default();
    let after = fs::read_to_string(safe_join_relative(root, &path)?).map_err(stringify)?;
    let entry = JournalEntry {
        record_id: record.id.clone(),
        before: None,
        after,
        created_dirs: note_dirs_for(&path),
        file_stamps: Vec::new(),
        created_folder: None,
        link_id,
        path,
    };
    Ok((
        ProjectResult {
            outcome: "created".into(),
            path: entry.path.clone(),
            dir: folder.to_string_lossy().to_string(),
            linked: entry.link_id.is_some(),
            undo_token: None,
        },
        changes,
        Some(entry),
    ))
}

/// 文件夹里已有 index.md 但不构成完整档案：补齐编号、类型和标题，正文原样保留。
fn adopt_index(
    root: &Path,
    folder: &Path,
    module: &str,
    title: &str,
    link_id: Option<&str>,
) -> AppResult<(ProjectResult, RecordChanges, JournalEntry)> {
    crate::records::write_locked(root, |index| {
        let index_path = folder.join("index.md");
        let key = match linked_key(root, &index_path) {
            Some(key) => key,
            None => relative_path(root, &index_path),
        };
        let raw = fs::read_to_string(&index_path).map_err(stringify)?;
        let (mut fields, body) = match split_frontmatter(&raw) {
            Some((frontmatter, body)) => {
                let fields: Map<String, Value> =
                    serde_yaml::from_str(frontmatter).map_err(stringify)?;
                (fields, body.trim().to_string())
            }
            // 没有 frontmatter 的文件：全部内容进正文，不丢一个字。
            None => (Map::new(), raw.trim().to_string()),
        };
        if !field_filled(&fields, "id") {
            let id = crate::records::allocate_id(root, index, module, &record_year(&fields))?;
            fields.insert("id".into(), Value::String(id));
        }
        if !field_filled(&fields, "module") {
            fields.insert("module".into(), Value::String(module.to_string()));
        }
        if !field_filled(&fields, "title") {
            fields.insert("title".into(), Value::String(title.to_string()));
        }
        let content = render_markdown(&fields, &body)?;
        if fs::read_to_string(&index_path).map_err(stringify)? != raw {
            return Err("档案在处理期间被外部修改，未覆盖。".into());
        }
        let record = parse_record(root, &index_path, &content, &key)?;
        if index
            .records()
            .any(|r| r.id == record.id && r.path != record.path)
            || record.module != module
        {
            return Err("项目档案已变化或编号重复。".into());
        }
        atomic_write(&index_path, &content)?;
        let entry = JournalEntry {
            record_id: record.id.clone(),
            before: Some(raw),
            after: content,
            created_dirs: Vec::new(),
            file_stamps: Vec::new(),
            created_folder: None,
            link_id: link_id.map(str::to_string),
            path: key.clone(),
        };
        let changes = index.apply(vec![record], vec![]);
        Ok((
            ProjectResult {
                outcome: "adopted".into(),
                path: key,
                dir: folder.to_string_lossy().to_string(),
                linked: link_id.is_some(),
                undo_token: None,
            },
            changes,
            entry,
        ))
    })
}

/// 选择已有的文件夹。scope = children 时把子文件夹逐个登记。
#[tauri::command]
pub fn add_project_folder(
    workspace_path: String,
    dir: String,
    module: String,
    scope: Option<String>,
) -> AppResult<AddProjectResult> {
    let root = normalize_workspace_path_public(&workspace_path)?;
    let dir = normalize_workspace_path_public(&dir)?;
    if !PROJECT_MODULES.contains(&module.as_str()) {
        return Err("项目类型只能是诉讼或非诉。".into());
    }
    if !dir.is_dir() {
        return Err(format!("文件夹不存在：{}", dir.display()));
    }
    let targets = if scope.as_deref() == Some("children") {
        let (folders, _) = list_folder(&dir);
        if folders.is_empty() {
            return Err("这个文件夹里没有可添加的子文件夹。".into());
        }
        folders
    } else {
        vec![dir]
    };
    let mut items = Vec::new();
    let mut skipped = Vec::new();
    let mut changes = empty_changes();
    let mut entries = Vec::new();
    for folder in targets {
        match add_one(&root, &folder, &module, None, false) {
            Ok((result, folder_changes, entry)) => {
                items.push(result);
                extend_changes(&mut changes, folder_changes);
                if let Some(entry) = entry {
                    entries.push(entry);
                }
            }
            Err(error) => skipped.push(format!("{}：{}", folder.display(), error)),
        }
    }
    let token = write_journal(&root, "添加项目文件夹", entries)?;
    if let Some(token) = token {
        for item in &mut items {
            if item.outcome != "exists" {
                item.undo_token = Some(token.clone());
            }
        }
    }
    if items.is_empty() && !skipped.is_empty() {
        return Err(format!("没有添加任何项目。{}", skipped.join("；")));
    }
    Ok(AddProjectResult {
        items,
        skipped,
        changes,
    })
}

fn validate_folder_name(name: &str) -> AppResult<()> {
    if name.is_empty() {
        return Err("请填写文件夹名称。".into());
    }
    if name.starts_with('.') {
        return Err("文件夹名称不能以句点开头。".into());
    }
    if name.chars().count() > 80 {
        return Err("文件夹名称太长（最多 80 个字符）。".into());
    }
    if name.chars().any(|ch| {
        ch.is_control() || matches!(ch, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
    }) {
        return Err("文件夹名称不能包含 / \\ : * ? \" < > | 或换行等字符。".into());
    }
    Ok(())
}

/// 新建文件夹并建立档案。
#[tauri::command]
pub fn create_project_folder(
    workspace_path: String,
    parent_dir: String,
    name: String,
    module: String,
) -> AppResult<AddProjectResult> {
    let root = normalize_workspace_path_public(&workspace_path)?;
    let parent = normalize_workspace_path_public(&parent_dir)?;
    let name = name.trim().to_string();
    validate_folder_name(&name)?;
    if !PROJECT_MODULES.contains(&module.as_str()) {
        return Err("项目类型只能是诉讼或非诉。".into());
    }
    if parent.starts_with(&root) {
        // 工作区内：默认位置可能还没有分类文件夹（matters/诉讼），顺手补上。
        fs::create_dir_all(&parent).map_err(stringify)?;
    } else if !parent.is_dir() {
        return Err(format!("保存位置不存在：{}", parent.display()));
    }
    let target = parent.join(&name);
    if target.exists() {
        return Err(format!("同名文件夹已存在：{}", target.display()));
    }
    if target.starts_with(&root) && !target.starts_with(root.join("matters")) {
        return Err("工作区内的新项目请建在 matters 文件夹下，这样才能被识别为项目。".into());
    }
    fs::create_dir_all(&target).map_err(stringify)?;
    let created = add_one(&root, &target, &module, Some(&name), true);
    let (mut result, changes, entry) = match created {
        Ok(outcome) => outcome,
        Err(error) => {
            // 刚建的空文件夹收回，不留半成品。
            if fs::remove_dir(&target).is_err() {
                let _ = fs::remove_dir_all(&target);
            }
            return Err(error);
        }
    };
    let mut entry = entry.ok_or("新建项目缺少撤销信息。")?;
    entry.created_folder = Some(target.to_string_lossy().to_string());
    entry.file_stamps = hash_dir(&target)?;
    let token = write_journal(&root, "新建项目文件夹", vec![entry])?;
    result.undo_token = token;
    Ok(AddProjectResult {
        items: vec![result],
        skipped: Vec::new(),
        changes,
    })
}

/// 给文件夹补建档案（自动建档与手动“生成档案”共用）。
#[tauri::command]
pub fn ensure_project_index(
    workspace_path: String,
    dir: String,
    module: String,
    title: Option<String>,
) -> AppResult<EnsureResult> {
    let root = normalize_workspace_path_public(&workspace_path)?;
    let dir = normalize_workspace_path_public(&dir)?;
    ensure_dir(&root, &dir, &module, title.as_deref())
        .map(|(result, changes)| EnsureResult { result, changes })
}

fn ensure_dir(
    root: &Path,
    dir: &Path,
    module: &str,
    title: Option<&str>,
) -> AppResult<(ProjectResult, RecordChanges)> {
    if !PROJECT_MODULES.contains(&module) {
        return Err("项目类型只能是诉讼或非诉。".into());
    }
    if !dir.is_dir() {
        return Err(format!("文件夹不存在：{}", dir.display()));
    }
    let (result, changes, _entry) = add_one(root, dir, module, title, false)?;
    Ok((result, changes))
}

// ---------------------------------------------------------------------------
// 撤销
// ---------------------------------------------------------------------------

fn verify_entry(root: &Path, entry: &JournalEntry) -> AppResult<()> {
    if let Some(folder) = &entry.created_folder {
        let folder = Path::new(folder);
        if !folder.is_dir() {
            return Err("项目文件夹已不在原位，未撤销。".into());
        }
        if hash_dir(folder)? != entry.file_stamps {
            return Err("文件夹里有建档后新增或修改的文件，未自动撤销。".into());
        }
        return Ok(());
    }
    let target = safe_join_relative(root, &entry.path)?;
    let current = fs::read_to_string(&target).ok();
    match current {
        Some(content) if content == entry.after => Ok(()),
        // 文件已不在（比如用户手动删过）且本次建档就是新建，视为无需再删。
        None if entry.before.is_none() => Ok(()),
        Some(_) => Err(format!("{} 建档后已被修改，未撤销。", entry.path)),
        None => Err(format!("{} 已被移走或无法读取，未撤销。", entry.path)),
    }
}

fn apply_entry(root: &Path, entry: &JournalEntry) -> AppResult<()> {
    if let Some(folder) = &entry.created_folder {
        fs::remove_dir_all(folder).map_err(stringify)?;
        return Ok(());
    }
    let target = safe_join_relative(root, &entry.path)?;
    match &entry.before {
        Some(raw) => atomic_write(&target, raw)?,
        None => {
            if target.exists() {
                fs::remove_file(&target).map_err(stringify)?;
            }
        }
    }
    for dir in entry.created_dirs.iter().rev() {
        if let Ok(dir) = safe_join_relative(root, dir) {
            // 只移除空目录；留有用户文件时不动。
            let _ = fs::remove_dir(&dir);
        }
    }
    Ok(())
}

#[tauri::command]
pub fn undo_project_action(workspace_path: String, token: String) -> AppResult<RecordChanges> {
    let root = normalize_workspace_path_public(&workspace_path)?;
    if token.is_empty() || !token.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err("撤销凭证无效。".into());
    }
    crate::records::write_locked(&root, |index| {
        let journal_path = safe_join_relative(&root, &format!("{}/{}.json", UNDO_DIR, token))?;
        let journal: Journal = match fs::read_to_string(&journal_path) {
            Ok(raw) => serde_json::from_str(&raw)
                .map_err(|error| format!("撤销凭证无法解析：{}", error))?,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Err("撤销凭证不存在或已使用。".into())
            }
            Err(error) => return Err(stringify(error)),
        };
        // 先整体核对，再统一撤销，避免撤到一半发现对不上。
        for entry in &journal.entries {
            verify_entry(&root, entry)?;
        }
        let mut removed = Vec::new();
        for entry in journal.entries.iter().rev() {
            apply_entry(&root, entry)?;
            // 无论新建还是收养，撤销后磁盘上都不再是可读档案。
            removed.push(entry.record_id.clone());
            if let Some(link_id) = &entry.link_id {
                let _ = remove_link(&root, link_id);
            }
        }
        let _ = fs::remove_file(&journal_path);
        index.require_snapshot = true;
        let mut changes = index.apply(Vec::new(), removed);
        changes.diagnostics = Vec::new();
        Ok(changes)
    })
}

// ---------------------------------------------------------------------------
// 链接管理
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn remove_project_link(workspace_path: String, link_id: String) -> AppResult<RecordChanges> {
    let root = normalize_workspace_path_public(&workspace_path)?;
    crate::records::unlink_project(&root, &link_id)
}

#[tauri::command]
pub fn relocate_project_link(
    workspace_path: String,
    link_id: String,
    new_dir: String,
) -> AppResult<()> {
    let root = normalize_workspace_path_public(&workspace_path)?;
    let new_dir = normalize_workspace_path_public(&new_dir)?;
    if !new_dir.is_dir() {
        return Err(format!("文件夹不存在：{}", new_dir.display()));
    }
    crate::records::write_locked(&root, |index| {
        let mut registry = load(&root)?;
        if let Some(other) = registry
            .links
            .iter()
            .find(|link| link.id != link_id && same_dir(link.path(), &new_dir).unwrap_or(false))
        {
            return Err(format!("这个文件夹已经是项目「{}」。", other.name));
        }
        let current_key = format!("@{}/index.md", link_id);
        let expected_id = index
            .records()
            .find(|record| record.path.as_deref() == Some(current_key.as_str()))
            .map(|record| record.id.clone());
        validate_link_dir(&root, &new_dir)?;
        let link = registry.find_mut(&link_id).ok_or("项目链接不存在。")?;
        let actual = check_archive(&new_dir, &link.module, index, Some(&current_key))?
            .ok_or("请选择含完整 index.md 的项目原目录。")?;
        if index_state(&new_dir.join("index.md")).1 != "ready" {
            return Err("目标项目档案不完整。".into());
        }
        let expected = link
            .record_id
            .as_ref()
            .or(expected_id.as_ref())
            .ok_or("旧链接无原始编号，请核对原件后解除并重新添加。")?;
        if actual != *expected {
            return Err(format!(
                "新位置的编号 {actual} 与原项目 {expected} 不一致。"
            ));
        }
        link.record_id = Some(actual);
        link.dir = new_dir.to_string_lossy().to_string();
        link.name = folder_name(&new_dir);
        save(&root, &registry)?;
        index.require_snapshot = true;
        Ok(())
    })
}

// ---------------------------------------------------------------------------
// 链接清单
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectLinkInfo {
    pub id: String,
    pub dir: String,
    pub module: String,
    pub name: String,
    pub added_at: String,
    /// 文件夹已移走或无法访问。
    pub missing: bool,
}

#[tauri::command]
pub fn list_project_links(workspace_path: String) -> AppResult<Vec<ProjectLinkInfo>> {
    let root = normalize_workspace_path_public(&workspace_path)?;
    Ok(load(&root)?
        .links
        .into_iter()
        .map(|link| ProjectLinkInfo {
            missing: !link.path().is_dir(),
            id: link.id,
            dir: link.dir,
            module: link.module,
            name: link.name,
            added_at: link.added_at,
        })
        .collect())
}

// ---------------------------------------------------------------------------
// 项目文件
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectFileEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
    pub modified: i64,
    pub extension: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectFiles {
    pub case_root: String,
    pub entries: Vec<ProjectFileEntry>,
}

#[tauri::command]
pub fn list_project_files(workspace_path: String, record_path: String) -> AppResult<ProjectFiles> {
    let root = normalize_workspace_path_public(&workspace_path)?;
    let case_root = crate::litigation_organizer::resolve_litigation_case_root(&root, &record_path)?;
    let mut items = Vec::new();
    for entry in WalkDir::new(&case_root)
        .max_depth(4)
        .min_depth(1)
        .into_iter()
        .filter_entry(|entry| {
            let name = entry.file_name().to_string_lossy();
            !name.starts_with('.')
        })
    {
        let entry = entry.map_err(stringify)?;
        let metadata = entry.metadata().map_err(stringify)?;
        let modified = metadata
            .modified()
            .ok()
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|duration| duration.as_secs() as i64)
            .unwrap_or_default();
        items.push(ProjectFileEntry {
            name: entry.file_name().to_string_lossy().to_string(),
            path: entry
                .path()
                .strip_prefix(&case_root)
                .map_err(stringify)?
                .to_string_lossy()
                .replace('\\', "/"),
            is_dir: entry.file_type().is_dir(),
            size: metadata.len(),
            modified,
            extension: entry
                .path()
                .extension()
                .and_then(|ext| ext.to_str())
                .map(str::to_lowercase)
                .unwrap_or_default(),
        });
    }
    items.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then_with(|| a.name.cmp(&b.name)));
    Ok(ProjectFiles {
        case_root: case_root.to_string_lossy().to_string(),
        entries: items,
    })
}

// ---------------------------------------------------------------------------
// 档案模板：新建项目文件夹的 index.md 正文来自 .legalbiz/templates/index.md
// ---------------------------------------------------------------------------

/// 内置默认模板；{{title}} 会替换成项目名。
pub(crate) const DEFAULT_INDEX_TEMPLATE: &str =
    "（办案记录：按时间倒序追加，最新的写在最上面。）\n";

fn index_template_path(root: &Path) -> PathBuf {
    root.join(".legalbiz").join("templates").join("index.md")
}

fn template_body(root: &Path, title: &str) -> String {
    let raw = fs::read_to_string(index_template_path(root))
        .unwrap_or_else(|_| DEFAULT_INDEX_TEMPLATE.to_string());
    if raw.trim().is_empty() {
        DEFAULT_INDEX_TEMPLATE.to_string()
    } else {
        raw.replace("{{title}}", title).replace("{{案名}}", title)
    }
}

#[tauri::command]
pub fn read_index_template(workspace_path: String) -> AppResult<String> {
    let root = normalize_workspace_path_public(&workspace_path)?;
    Ok(fs::read_to_string(index_template_path(&root))
        .unwrap_or_else(|_| DEFAULT_INDEX_TEMPLATE.to_string()))
}

#[tauri::command]
pub fn save_index_template(workspace_path: String, content: String) -> AppResult<()> {
    let root = normalize_workspace_path_public(&workspace_path)?;
    if content.trim().is_empty() {
        return Err("模板内容不能为空；想用回默认请点「恢复默认」。".into());
    }
    let path = index_template_path(&root);
    fs::create_dir_all(path.parent().expect("模板路径有父目录")).map_err(stringify)?;
    atomic_write(&path, &content)
}

#[tauri::command]
pub fn reset_index_template(workspace_path: String) -> AppResult<()> {
    let root = normalize_workspace_path_public(&workspace_path)?;
    let path = index_template_path(&root);
    if path.exists() {
        fs::remove_file(&path).map_err(stringify)?;
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// 自动建档：打开/重读工作区时，给分类文件夹下没有 index.md 的子文件夹建档
// ---------------------------------------------------------------------------

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoEnsureResult {
    /// 本次建档的文件夹名（相对各自分类文件夹）。
    pub ensured: Vec<String>,
    /// 一个撤销凭证覆盖本次全部建档；没有建档时为 None。
    pub undo_token: Option<String>,
    pub changes: RecordChanges,
}

fn read_workspace_config(root: &Path) -> AppResult<crate::WorkspaceConfig> {
    let raw =
        fs::read_to_string(crate::workspace::workspace_config_path(root)).map_err(stringify)?;
    let mut config: crate::WorkspaceConfig = serde_json::from_str(&raw).map_err(stringify)?;
    crate::config::migrate_config(&mut config);
    Ok(config)
}

/// watch_dirs 里没有类型标注，按路径里的「非诉」字样推断；默认按诉讼处理。
fn module_for_watch(rel: &str) -> &'static str {
    if rel
        .split(['/', '\\'])
        .any(|segment| segment.contains("非诉"))
    {
        "non_litigation"
    } else {
        "litigation"
    }
}

#[tauri::command]
pub fn auto_ensure_project_indexes(workspace_path: String) -> AppResult<AutoEnsureResult> {
    let root = normalize_workspace_path_public(&workspace_path)?;
    let config = read_workspace_config(&root)?;
    if !config.projects.auto_ensure_index {
        return Ok(AutoEnsureResult {
            ensured: Vec::new(),
            undo_token: None,
            changes: empty_changes(),
        });
    }
    // 分类文件夹 = 配置里的 watch_dirs（工作区内相对路径）+ 标准位置 matters/诉讼、matters/非诉。
    let mut watch: Vec<(PathBuf, &str)> = Vec::new();
    for rel in &config.projects.watch_dirs {
        let rel_path = Path::new(rel);
        if rel_path.is_absolute()
            || rel_path
                .components()
                .any(|component| matches!(component, std::path::Component::ParentDir))
        {
            continue;
        }
        let module = module_for_watch(rel);
        let dir = root.join(rel_path);
        if !watch.iter().any(|(existing, _)| *existing == dir) {
            watch.push((dir, module));
        }
    }
    for (name, module) in [("诉讼", "litigation"), ("非诉", "non_litigation")] {
        let dir = root.join("matters").join(name);
        if !watch.iter().any(|(existing, _)| *existing == dir) {
            watch.push((dir, module));
        }
    }

    let mut ensured: Vec<String> = Vec::new();
    let mut entries: Vec<JournalEntry> = Vec::new();
    let mut changes = empty_changes();
    for (dir, module) in watch {
        let Ok(children) = fs::read_dir(&dir) else {
            continue;
        };
        let mut folders: Vec<PathBuf> = children
            .flatten()
            .map(|entry| entry.path())
            .filter(|path| {
                path.is_dir() && !entry_is_hidden(path) && !path.join("index.md").exists()
            })
            .collect();
        folders.sort();
        for folder in folders {
            // 已在索引或登记表里的文件夹会返回 exists/ready，自然跳过。
            match add_one(&root, &folder, module, None, false) {
                Ok((result, next, entry)) => {
                    if result.outcome == "created" {
                        ensured.push(
                            folder
                                .file_name()
                                .map(|name| name.to_string_lossy().to_string())
                                .unwrap_or_else(|| folder.display().to_string()),
                        );
                        changes.upserted.extend(next.upserted);
                        changes.removed.extend(next.removed);
                        changes.diagnostics.extend(next.diagnostics);
                        if let Some(entry) = entry {
                            entries.push(entry);
                        }
                    }
                }
                Err(_) => continue, // 单个文件夹失败不阻塞其余建档
            }
        }
    }
    let undo_token = write_journal(&root, "自动建档", entries)?;
    Ok(AutoEnsureResult {
        ensured,
        undo_token,
        changes,
    })
}

fn entry_is_hidden(path: &Path) -> bool {
    path.file_name()
        .and_then(|name| name.to_str())
        .map(|name| name.starts_with('.'))
        .unwrap_or(false)
}
