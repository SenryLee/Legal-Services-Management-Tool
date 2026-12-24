//! 只缓存当前工作区。手动重读强制从 Markdown 重建，聚焦刷新按文件状态复用已解析记录。
use crate::records::RecordChanges;
use crate::workspace::{
    is_initialized_workspace, parse_record, read_or_create_config_with_diagnostic, relative_path,
    safe_join_relative, scan_records, stringify,
};
use crate::{AppResult, RecordSummary, WorkspaceConfig, WorkspaceDiagnostic, WorkspaceSnapshot};
use serde::Serialize;
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

static ACTIVE: Mutex<Option<Index>> = Mutex::new(None);

#[derive(Serialize)]
#[serde(untagged)]
pub enum Refresh {
    Full(WorkspaceSnapshot),
    Delta(RecordChanges),
}

struct Entry {
    stamp: Option<(SystemTime, u64)>,
    record: RecordSummary,
    searchable_body: String,
}

impl Entry {
    fn new(stamp: Option<(SystemTime, u64)>, mut record: RecordSummary) -> Self {
        // 只保留一份检索文本；正文详情始终读文件，摘要复制不携带长正文。
        let searchable_body = record.body.take().unwrap_or_default().to_lowercase();
        Self {
            stamp,
            record,
            searchable_body,
        }
    }
}

pub struct Index {
    root: PathBuf,
    pub config: WorkspaceConfig,
    pub require_snapshot: bool,
    pub diagnostics: Vec<WorkspaceDiagnostic>,
    entries: BTreeMap<String, Arc<Entry>>,
    ids: BTreeMap<String, Vec<String>>,
}

fn stamp(path: &Path) -> Option<(SystemTime, u64)> {
    let meta = fs::metadata(path).ok()?;
    Some((meta.modified().ok()?, meta.len()))
}

impl Index {
    fn scan(root: &Path, previous: Option<&Index>) -> AppResult<Self> {
        let (config, warning) = read_or_create_config_with_diagnostic(root)?;
        let mut index = Self {
            root: root.to_path_buf(),
            config,
            require_snapshot: false,
            diagnostics: Vec::new(),
            entries: BTreeMap::new(),
            ids: BTreeMap::new(),
        };
        index.diagnostics = scan_records(root, |path| {
            let key = relative_path(root, path);
            let current = stamp(path);
            let cached = previous
                .and_then(|old| old.entries.get(&key))
                .filter(|entry| current.is_some() && entry.stamp == current);
            let entry = match cached {
                Some(entry) => Arc::clone(entry),
                None => {
                    let raw = fs::read_to_string(path).map_err(stringify)?;
                    let record = parse_record(root, path, &raw, &key)?;
                    Arc::new(Entry::new(current, record))
                }
            };
            index
                .ids
                .entry(entry.record.id.clone())
                .or_default()
                .push(key.clone());
            index.entries.insert(key, entry);
            Ok(())
        });
        match crate::projects::load(root) {
            Ok(registry) => index.scan_links(root, &registry, previous),
            Err(error) => index.diagnostics.push(WorkspaceDiagnostic {
                severity: "warning".into(),
                path: Some(".legalbiz/projects.json".into()),
                message: format!(
                    "项目登记文件无法读取（{}），已跳过登记的项目文件夹。",
                    error
                ),
            }),
        }
        match crate::recovery::diagnostics(root) {
            Ok(pending) => index.diagnostics.extend(pending),
            Err(error) => index.diagnostics.push(WorkspaceDiagnostic {
                severity: "warning".into(),
                path: Some(".legalbiz/recovery".into()),
                message: format!("无法核对中断的操作清单：{}", error),
            }),
        }
        if let Some(warning) = warning {
            index.diagnostics.insert(0, warning);
        }
        for (id, paths) in &index.ids {
            if paths.len() > 1 {
                index.diagnostics.push(WorkspaceDiagnostic {
                    severity: "warning".into(),
                    message: format!(
                        "记录 ID“{}”出现 {} 次（{}）。请先修复重复编号，再重读 MD。",
                        id,
                        paths.len(),
                        paths.join("；")
                    ),
                    path: None,
                });
            }
        }
        Ok(index)
    }

    pub(crate) fn snapshot(&self) -> WorkspaceSnapshot {
        let mut records: Vec<_> = self.records().cloned().collect();
        records.sort_by(|a, b| b.date.cmp(&a.date).then(a.title.cmp(&b.title)));
        WorkspaceSnapshot {
            config: self.config.clone(),
            records,
            workspace_path: self.root.to_string_lossy().into(),
            diagnostics: self.diagnostics.clone(),
        }
    }

    pub fn records(&self) -> impl Iterator<Item = &RecordSummary> {
        self.entries.values().map(|e| &e.record)
    }

    pub fn contains(&self, id: &str) -> bool {
        self.ids.contains_key(id)
    }

    pub fn by_id(&self, id: &str) -> AppResult<&RecordSummary> {
        let paths = self
            .ids
            .get(id)
            .ok_or_else(|| format!("未找到记录：{}。请重读 MD。", id))?;
        if paths.len() != 1 {
            return Err(format!("记录编号 {} 不唯一，请先清理重复记录。", id));
        }
        Ok(&self.entries[&paths[0]].record)
    }

    pub fn apply(&mut self, upserted: Vec<RecordSummary>, removed: Vec<String>) -> RecordChanges {
        for id in &removed {
            if let Some(paths) = self.ids.remove(id) {
                for path in paths {
                    self.entries.remove(&path);
                }
            }
        }
        let mut summaries = Vec::with_capacity(upserted.len());
        for record in upserted {
            let key = record.path.clone().expect("磁盘记录有路径");
            // `@` 键指向登记的项目文件夹，不在工作区目录树下。
            let path =
                safe_join_relative(&self.root, &key).unwrap_or_else(|_| self.root.join(&key));
            let entry = Entry::new(stamp(&path), record);
            summaries.push(entry.record.clone());
            self.ids.insert(entry.record.id.clone(), vec![key.clone()]);
            self.entries.insert(key, Arc::new(entry));
        }
        RecordChanges {
            upserted: summaries,
            removed,
            diagnostics: self.diagnostics.clone(),
            trash_id: None,
        }
    }

    /// 登记的项目文件夹不在工作区目录树里，单独读它们的 index.md。
    fn scan_links(
        &mut self,
        root: &Path,
        registry: &crate::projects::Registry,
        previous: Option<&Index>,
    ) {
        for link in &registry.links {
            let key = format!("@{}/index.md", link.id);
            if !link.path().is_dir() {
                self.diagnostics.push(WorkspaceDiagnostic {
                    severity: "warning".into(),
                    path: Some(key),
                    message: format!(
                        "项目「{}」的文件夹已移走或无法访问（{}）。请到设置的项目文件夹里重新定位。",
                        link.name, link.dir
                    ),
                });
                continue;
            }
            let path = link.path().join("index.md");
            if !path.is_file() {
                self.diagnostics.push(WorkspaceDiagnostic {
                    severity: "warning".into(),
                    path: Some(key),
                    message: format!("项目「{}」缺少 index.md，请重新定位。", link.name),
                });
                continue;
            }
            let current = stamp(&path);
            let cached = previous
                .and_then(|old| old.entries.get(&key))
                .filter(|entry| current.is_some() && entry.stamp == current);
            let entry = match cached {
                Some(entry) => Arc::clone(entry),
                None => {
                    let raw = match fs::read_to_string(&path) {
                        Ok(raw) => raw,
                        Err(error) => {
                            self.diagnostics.push(WorkspaceDiagnostic {
                                severity: "warning".into(),
                                path: Some(key),
                                message: format!("读取项目档案失败：{}", stringify(error)),
                            });
                            continue;
                        }
                    };
                    match parse_record(root, &path, &raw, &key) {
                        Ok(record) => Arc::new(Entry::new(current, record)),
                        Err(error) => {
                            self.diagnostics.push(WorkspaceDiagnostic {
                                severity: "warning".into(),
                                path: Some(key),
                                message: format!("项目档案未被读取：{}", error),
                            });
                            continue;
                        }
                    }
                }
            };
            if link
                .record_id
                .as_ref()
                .is_some_and(|id| *id != entry.record.id)
                || link.module != entry.record.module
            {
                self.diagnostics.push(WorkspaceDiagnostic {
                    severity: "warning".into(),
                    path: Some(key),
                    message: format!("项目「{}」编号或模块不符，未加载。", link.name),
                });
                continue;
            }
            self.ids
                .entry(entry.record.id.clone())
                .or_default()
                .push(key.clone());
            self.entries.insert(key, entry);
        }
    }
}

pub fn with_index<T>(root: &Path, run: impl FnOnce(&mut Index) -> AppResult<T>) -> AppResult<T> {
    let mut active = ACTIVE.lock().map_err(stringify)?;
    if active.as_ref().is_none_or(|index| index.root != root) {
        *active = None;
        let mut rebuilt = Index::scan(root, None)?;
        rebuilt.require_snapshot = true;
        *active = Some(rebuilt);
    }
    run(active.as_mut().unwrap())
}

pub fn peek<T>(root: &Path, run: impl FnOnce(Option<&Index>) -> AppResult<T>) -> AppResult<T> {
    let active = ACTIVE.lock().map_err(stringify)?;
    run(active.as_ref().filter(|index| index.root == root))
}

pub fn reload(root: &Path) -> AppResult<WorkspaceSnapshot> {
    let mut active = ACTIVE.lock().map_err(stringify)?;
    *active = None;
    let index = Index::scan(root, None)?;
    let snapshot = index.snapshot();
    *active = Some(index);
    Ok(snapshot)
}

pub fn refresh(root: &Path) -> AppResult<Option<Refresh>> {
    if !is_initialized_workspace(root) {
        return Err("工作区或配置文件已移动，请重新选择工作区。".into());
    }
    let mut active = ACTIVE.lock().map_err(stringify)?;
    if active.as_ref().is_some_and(|index| index.root != root) {
        *active = None;
    }
    let old = active.as_ref();
    let new = Index::scan(root, old)?;
    let changes = if let Some(old) = old.filter(|old| {
        !old.require_snapshot && old.diagnostics == new.diagnostics && old.config == new.config
    }) {
        let removed: Vec<_> = old
            .ids
            .keys()
            .filter(|id| !new.contains(id))
            .cloned()
            .collect();
        let upserted: Vec<_> = new
            .entries
            .iter()
            .filter(|(path, item)| {
                old.entries
                    .get(*path)
                    .is_none_or(|prev| prev.record.revision != item.record.revision)
            })
            .map(|(_, item)| item.record.clone())
            .collect();
        if removed.is_empty() && upserted.is_empty() {
            None
        } else if !new.diagnostics.is_empty() {
            Some(Refresh::Full(new.snapshot()))
        } else {
            Some(Refresh::Delta(RecordChanges {
                upserted,
                removed,
                diagnostics: vec![],
                trash_id: None,
            }))
        }
    } else {
        Some(Refresh::Full(new.snapshot()))
    };
    *active = Some(new);
    Ok(changes)
}

pub fn search_bodies(root: &Path, query: &str) -> AppResult<Vec<String>> {
    let query = query.trim().to_lowercase();
    with_index(root, |index| {
        Ok(index
            .entries
            .iter()
            .filter(|(_, entry)| entry.searchable_body.contains(&query))
            .map(|(path, _)| path.clone())
            .collect())
    })
}

/// 独立读取，避免吞掉前台尚未接收的增量变更。
pub(crate) fn automation_snapshot(root: &Path) -> AppResult<WorkspaceSnapshot> {
    Ok(Index::scan(root, None)?.snapshot())
}

pub fn active_root() -> Option<PathBuf> {
    ACTIVE
        .lock()
        .ok()
        .and_then(|g| g.as_ref().map(|idx| idx.root.clone()))
}
