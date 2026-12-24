//! 表单、收件箱、Agent 共用的记录写入和日程联动。
use crate::attachments::resolve_attachments_dir;
use crate::record_index::{with_index, Index};
use crate::recovery::Pending;
use crate::workspace::{
    atomic_write, parse_record, read_record, record_path, record_year, relative_path,
    render_markdown, safe_join_relative, stringify, title_from_fields, value_to_string, write_json,
};
use crate::{litigation_organizer, trash, AppResult, RecordSummary, WorkspaceDiagnostic};
use serde::Serialize;
use serde_json::{Map, Value};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use walkdir::WalkDir;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordChanges {
    pub upserted: Vec<RecordSummary>,
    pub removed: Vec<String>,
    pub diagnostics: Vec<WorkspaceDiagnostic>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trash_id: Option<String>,
}

pub(crate) fn write_locked<T>(
    root: &Path,
    run: impl FnOnce(&mut Index) -> AppResult<T>,
) -> AppResult<T> {
    with_index(root, |index| {
        let lock = fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .read(true)
            .open(safe_join_relative(root, ".legalbiz/records.lock")?)
            .map_err(stringify)?;
        lock.try_lock()
            .map_err(|err| format!("工作区正在写入，请稍后重试：{}", err))?;
        run(index)
    })
}

fn remember(map: &mut BTreeMap<String, u64>, name: &str) {
    let name = name
        .strip_suffix(".md")
        .or_else(|| name.strip_suffix("-attachments"))
        .unwrap_or(name);
    if let Some((key, suffix)) = name.rsplit_once('-') {
        if key.len() == 8 && key.as_bytes()[3] == b'-' {
            if let Ok(n) = suffix.parse::<u64>() {
                let highest = map.entry(key.into()).or_default();
                *highest = (*highest).max(n);
            }
        }
    }
}

fn sequences(root: &Path, index: &Index) -> AppResult<(PathBuf, BTreeMap<String, u64>)> {
    let path = safe_join_relative(root, ".legalbiz/record-sequences.json")?;
    let mut map = BTreeMap::new();
    if path.exists() {
        map = serde_json::from_slice(&fs::read(&path).map_err(stringify)?)
            .map_err(|err| format!("编号文件损坏，请先修复：{}", err))?;
    } else {
        for record in index.records() {
            remember(&mut map, &record.id);
        }
        // 旧版本回收目录并不保留清单，第一次分配时由文件名补齐已删除编号。
        let trash = safe_join_relative(root, ".legalbiz/trash")?;
        if trash.is_dir() {
            for entry in WalkDir::new(trash).max_depth(5) {
                let entry = entry.map_err(stringify)?;
                if let Some(name) = entry.file_name().to_str() {
                    remember(&mut map, name);
                }
            }
        }
    }
    Ok((path, map))
}

fn retire(root: &Path, index: &Index, records: &[RecordSummary]) -> AppResult<String> {
    // 手工导入或重命名的记录可能尚未纳入本机编号表，在移出索引前保留该号。
    let (path, mut map) = sequences(root, index)?;
    let previous = map.clone();
    for record in records {
        remember(&mut map, &record.id);
    }
    if !path.exists() || previous != map {
        write_json(&path, &map)?;
    }
    trash::store(root, records)
}

// 分配后先落盘。中断可产生空号，不能把旧编号或孤立附件交给另一记录。
fn allocate(root: &Path, index: &Index, module: &str, year: &str) -> AppResult<(String, PathBuf)> {
    let id = allocate_id(root, index, module, year)?;
    let target = record_path(root, module, year, &id)?;
    Ok((id, target))
}

/// 只分配编号；项目文件夹等自定义位置的落点由调用方决定。
pub(crate) fn allocate_id(
    root: &Path,
    index: &Index,
    module: &str,
    year: &str,
) -> AppResult<String> {
    if year.len() != 4 || !year.bytes().all(|n| n.is_ascii_digit()) {
        return Err("业务日期年份无效，请检查日期。".into());
    }
    let prefix = match module {
        "client" => "CLI",
        "service_contract" => "CON",
        "litigation" => "LIT",
        "non_litigation" => "NON",
        "invoice" => "INV",
        "conflict_check" => "CHK",
        "calendar_event" => "CAL",
        _ => return Err(format!("未知模块：{}", module)),
    };
    let (path, mut sequences) = sequences(root, index)?;
    let key = format!("{}-{}", prefix, year);
    let next = sequences.entry(key.clone()).or_default();
    let id = loop {
        *next = next.checked_add(1).ok_or("记录编号已用尽。")?;
        let id = format!("{}-{:04}", key, next);
        let target = record_path(root, module, year, &id)?;
        let relative = relative_path(root, &target);
        let dir = resolve_attachments_dir(root, &relative)?;
        let occupied = if target.ends_with("index.md") {
            target.parent().unwrap()
        } else {
            &target
        };
        if !index.contains(&id)
            && !occupied.try_exists().map_err(stringify)?
            && !dir.try_exists().map_err(stringify)?
        {
            break id;
        }
    };
    write_json(&path, &sequences)?;
    Ok(id)
}

fn validate(index: &Index, module: &str, fields: &Map<String, Value>) -> AppResult<()> {
    let definition = index.config.modules.get(module).ok_or("业务模块不存在。")?;
    for field in &definition.fields {
        if field.required
            && fields
                .get(&field.key)
                .is_none_or(|value| value_to_string(value).trim().is_empty())
        {
            return Err(format!("请填写必填字段“{}”。", field.label));
        }
    }
    if module == "invoice" {
        if let Some(id) = fields
            .get("contract_id")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        {
            let contract = index.by_id(id)?;
            if contract.module != "service_contract" {
                return Err("开票记录必须关联服务合同。".into());
            }
            let values = |key: &str| {
                let value = |map: &Map<String, Value>| {
                    map.get(key)
                        .map(value_to_string)
                        .unwrap_or_default()
                        .trim()
                        .to_lowercase()
                };
                (value(fields), value(&contract.fields))
            };
            let (a, b) = values("client_id");
            let (a, b) = if a.is_empty() || b.is_empty() {
                values("client_name")
            } else {
                (a, b)
            };
            if !a.is_empty() && !b.is_empty() && a != b {
                return Err("合同与开票客户不匹配，请重新选择。".into());
            }
        }
    }
    if title_from_fields(fields, "").trim().is_empty() {
        return Err("标题不能为空。".into());
    }
    Ok(())
}

fn existing(
    root: &Path,
    index: &Index,
    path: &str,
    revision: Option<&str>,
) -> AppResult<RecordSummary> {
    let current = read_record(root, path)?;
    if current.revision.as_deref() != revision || index.by_id(&current.id)?.path != current.path {
        return Err("记录已被外部修改或移动，请保留当前草稿，重读 MD 后对比再保存。".into());
    }
    Ok(current)
}

fn linked<'a>(index: &'a Index, source: &RecordSummary) -> Vec<&'a RecordSummary> {
    if !matches!(source.module.as_str(), "litigation" | "non_litigation") {
        return vec![];
    }
    index
        .records()
        .filter(|event| {
            event.module == "calendar_event"
                && event.fields.get("source_record_id").and_then(Value::as_str)
                    == Some(source.id.as_str())
        })
        .collect()
}

struct Write {
    target: PathBuf,
    content: String,
    previous: Option<String>,
    record: RecordSummary,
}

impl Write {
    fn prepare(
        root: &Path,
        target: PathBuf,
        key: &str,
        fields: &Map<String, Value>,
        body: &str,
        old: Option<&RecordSummary>,
    ) -> AppResult<Self> {
        let previous = if let Some(old) = old {
            let raw = fs::read_to_string(&target).map_err(stringify)?;
            if parse_record(root, &target, &raw, key)?.revision != old.revision {
                return Err(format!("{} 已被外部修改，请重读 MD。", target.display()));
            }
            Some(raw)
        } else {
            if target.try_exists().map_err(stringify)? {
                return Err(format!("文件已存在，不覆盖：{}", target.display()));
            }
            None
        };
        let content = render_markdown(fields, body)?;
        let record = parse_record(root, &target, &content, key)?;
        Ok(Self {
            target,
            content,
            previous,
            record,
        })
    }

    fn commit(&self) -> AppResult<()> {
        let same = match &self.previous {
            Some(raw) => fs::read_to_string(&self.target).map_err(stringify)? == *raw,
            None => !self.target.try_exists().map_err(stringify)?,
        };
        if !same {
            return Err(format!(
                "{} 在保存期间已修改，请重读 MD。",
                self.target.display()
            ));
        }
        atomic_write(&self.target, &self.content)
    }

    fn undo(&self) -> AppResult<()> {
        if fs::read_to_string(&self.target).map_err(stringify)? != self.content {
            return Err(format!(
                "{} 在回滚前已修改，保留外部更改。",
                self.target.display()
            ));
        }
        if let Some(raw) = &self.previous {
            atomic_write(&self.target, raw)
        } else {
            fs::remove_file(&self.target).map_err(stringify)
        }
    }
}

fn reconcile_events(
    root: &Path,
    index: &Index,
    source: &RecordSummary,
    writes: &mut Vec<Write>,
    retired: &mut Vec<RecordSummary>,
) -> AppResult<()> {
    // 老版日程仅有来源记录 ID 和类型；首次修改时补上来源字段。手工日程不参与。
    let rules: &[(&str, &str, &str)] = match source.module.as_str() {
        "litigation" => &[
            ("hearing_date", "开庭", "开庭"),
            ("limitation_deadline", "期限", "关键期限"),
            ("next_task_due", "任务", "下一步任务"),
        ],
        "non_litigation" => &[
            ("delivery_deadline", "期限", "交付期限"),
            ("received_at", "任务", "接收日期"),
        ],
        _ => return Ok(()),
    };
    let current = linked(index, source);
    for &(key, kind, label) in rules {
        let mut matches = current.iter().copied().filter(|event| {
            match event.fields.get("source_field").and_then(Value::as_str) {
                Some(field) => field == key,
                None => event.fields.get("event_type").and_then(Value::as_str) == Some(kind),
            }
        });
        let old = matches.next();
        if matches.next().is_some() {
            return Err(format!(
                "事项 {} 有多个自动{}日程，请先核对。",
                source.id, label
            ));
        }
        let date = source
            .fields
            .get(key)
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        let original = old
            .map(|r| {
                existing(
                    root,
                    index,
                    r.path.as_deref().unwrap(),
                    r.revision.as_deref(),
                )
            })
            .transpose()?;
        if date.is_empty() {
            if let Some(record) = original {
                retired.push(record);
            }
            continue;
        }
        let parsed = chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d")
            .map_err(|_| format!("{}日期无效，请使用 YYYY-MM-DD。", label))?;
        let title = if key == "next_task_due" {
            source
                .fields
                .get("next_task")
                .and_then(Value::as_str)
                .filter(|v| !v.trim().is_empty())
        } else {
            None
        }
        .map(str::to_owned)
        .unwrap_or_else(|| format!("{} · {}", source.title, label));
        let (target, mut fields, body) = if let Some(original) = &original {
            (
                safe_join_relative(root, original.path.as_deref().unwrap())?,
                original.fields.clone(),
                original.body.clone().unwrap_or_default(),
            )
        } else {
            let (id, target) = allocate(
                root,
                index,
                "calendar_event",
                &parsed.format("%Y").to_string(),
            )?;
            let mut fields = Map::new();
            fields.insert("id".into(), id.into());
            fields.insert("module".into(), "calendar_event".into());
            fields.insert("status".into(), "待处理".into());
            fields.insert("time".into(), "".into());
            (
                target,
                fields,
                format!("由事项 {} 自动生成的{}日程。", source.id, label),
            )
        };
        if key == "hearing_date" {
            let forced = match source.fields.get("hearing_status").and_then(Value::as_str) {
                Some("取消") => Some("已取消"),
                Some("延期") => Some("已延期"),
                Some("已开庭") => Some("已完成"),
                _ => None,
            };
            if let Some(status) = forced {
                fields.insert("hearing_auto_status".into(), status.into());
                fields.insert("status".into(), status.into());
            } else if let Some(previous) = fields.remove("hearing_auto_status") {
                if fields.get("status") == Some(&previous) {
                    fields.insert("status".into(), "待处理".into());
                }
            }
        }
        fields.insert("source_record_id".into(), source.id.clone().into());
        fields.insert("source_field".into(), key.into());
        fields.insert("matter_id".into(), source.id.clone().into());
        fields.insert("date".into(), date.into());
        fields.insert("related_matter".into(), source.title.clone().into());
        fields.insert("event_type".into(), kind.into());
        fields.insert("title".into(), title.into());
        if old.is_none_or(|event| event.fields != fields) {
            let key = match &original {
                Some(record) => record.path.clone().unwrap_or_default(),
                None => relative_path(root, &target),
            };
            writes.push(Write::prepare(root, target, &key, &fields, &body, old)?);
        }
    }
    Ok(())
}

fn prepare_recovery(
    root: &Path,
    writes: &[Write],
    retired: &[RecordSummary],
) -> AppResult<Option<Pending>> {
    if writes.len() == 1 && retired.is_empty() {
        return Ok(None);
    }
    let files: Vec<_> = writes
        .iter()
        .map(|write| {
            serde_json::json!({
                "path": write.record.path,
                "before": write.previous,
                "after": write.content,
            })
        })
        .collect();
    let to_trash: Vec<_> = retired.iter().map(|r| &r.path).collect();
    let operation = format!("保存事项 {} 及关联日程", writes[0].record.id);
    Pending::begin(
        root,
        &operation,
        serde_json::json!({"writes":files,"toTrash":to_trash}),
    )
    .map(Some)
}

fn persist(
    root: &Path,
    index: &mut Index,
    main: Write,
    undo: Option<&str>,
) -> AppResult<RecordChanges> {
    let mut writes = Vec::new();
    let mut retired = Vec::new();
    reconcile_events(root, index, &main.record, &mut writes, &mut retired)?;
    writes.insert(0, main);
    if let Some(token) = undo {
        let path = undo_path(root, token)?;
        let mut entries = Vec::new();
        for w in &writes {
            entries.push(UndoFile {
                path: w.record.path.clone().unwrap(),
                before: w.previous.clone(),
                after: w.record.revision.clone(),
            });
        }
        for event in &retired {
            let key = event.path.as_deref().unwrap();
            if resolve_attachments_dir(root, key)?.exists() {
                return Err("自动日程带有附件目录，请手动核对后改期。".into());
            }
            let raw = fs::read_to_string(safe_join_relative(root, key)?).map_err(stringify)?;
            entries.push(UndoFile {
                path: key.into(),
                before: Some(raw),
                after: None,
            });
        }
        write_json(&path, &entries)?;
        let result = commit_batch(root, index, writes, retired);
        if result.is_err() {
            let _ = fs::remove_file(path);
        } else {
            index.require_snapshot = true;
        }
        return result;
    }
    commit_batch(root, index, writes, retired)
}

#[derive(serde::Serialize, serde::Deserialize)]
struct UndoFile {
    path: String,
    before: Option<String>,
    after: Option<String>,
}

fn undo_path(root: &Path, token: &str) -> AppResult<PathBuf> {
    if !token.starts_with("s-")
        || !token
            .chars()
            .all(|c| c.is_ascii_digit() || c == '-' || c == 's')
    {
        return Err("无效的助手撤销凭证。".into());
    }
    safe_join_relative(root, &format!(".legalbiz/undo/assistant/{token}.json"))
}

#[tauri::command]
pub fn undo_assistant(workspace_path: String, token: String) -> AppResult<RecordChanges> {
    let root = crate::normalize_workspace_path_public(&workspace_path)?;
    let receipt = undo_path(&root, &token)?;
    write_locked(&root, |index| {
        let files: Vec<UndoFile> =
            serde_json::from_slice(&fs::read(&receipt).map_err(stringify)?).map_err(stringify)?;
        let mut writes = Vec::new();
        let mut retired = Vec::new();
        for file in files {
            let target = safe_join_relative(&root, &file.path)?;
            let current = file
                .after
                .as_deref()
                .map(|rev| existing(&root, index, &file.path, Some(rev)))
                .transpose()?;
            if let Some(content) = file.before {
                let record = parse_record(&root, &target, &content, &file.path)?;
                if let Some(c) = &current {
                    if c.id != record.id || c.module != record.module {
                        return Err("原记录身份已改变。".into());
                    }
                } else if record.module != "calendar_event"
                    || !crate::workspace::is_standard_record_path(&root, &target)
                    || index.contains(&record.id)
                {
                    return Err("原日程无法安全还原。".into());
                }
                let previous = current
                    .map(|_| fs::read_to_string(&target).map_err(stringify))
                    .transpose()?;
                if let Some(raw) = &previous {
                    if parse_record(&root, &target, raw, &file.path)?.revision != file.after {
                        return Err("记录已变化。".into());
                    }
                }
                writes.push(Write {
                    target,
                    content,
                    previous,
                    record,
                });
            } else if let Some(c) = current {
                if c.module != "calendar_event"
                    || resolve_attachments_dir(&root, &file.path)?.exists()
                {
                    return Err("日程已有关联资料，无法直接撤销。".into());
                }
                retired.push(c);
            }
        }
        if writes.is_empty() {
            return Err("撤销凭证为空。".into());
        }
        let changes = commit_batch(&root, index, writes, retired)?;
        let _ = fs::remove_file(receipt);
        Ok(changes)
    })
}

fn commit_batch(
    root: &Path,
    index: &mut Index,
    writes: Vec<Write>,
    retired: Vec<RecordSummary>,
) -> AppResult<RecordChanges> {
    for write in &writes {
        fs::create_dir_all(write.target.parent().unwrap()).map_err(stringify)?;
    }
    let pending = prepare_recovery(root, &writes, &retired)?;
    let mut committed = 0;
    let result = (|| -> AppResult<()> {
        for write in &writes {
            write.commit()?;
            committed += 1;
        }
        if !retired.is_empty() {
            retire(root, index, &retired)?;
        }
        Ok(())
    })();
    if let Err(err) = result {
        for write in writes[..committed].iter().rev() {
            write
                .undo()
                .map_err(|e| format!("写入失败（{}），回滚失败（{}），请重读 MD 核对。", err, e))?;
        }
        if let Some(pending) = pending {
            pending.complete();
        }
        return Err(err);
    }
    if let Some(pending) = pending {
        pending.complete();
    }
    Ok(index.apply(
        writes.into_iter().map(|w| w.record).collect(),
        retired.into_iter().map(|r| r.id).collect(),
    ))
}

pub fn create(
    root: &Path,
    module: &str,
    fields: Map<String, Value>,
    body: String,
) -> AppResult<RecordChanges> {
    create_at(root, module, fields, body, None, true)
}

/// 在指定目录（工作区内外的项目文件夹）建档；dir 为 None 时落在标准位置。
/// skeleton 控制诉讼项目是否生成卷宗骨架：新建文件夹时生成，沿用已有文件夹时不生成。
pub(crate) fn create_at(
    root: &Path,
    module: &str,
    mut fields: Map<String, Value>,
    body: String,
    dir: Option<&Path>,
    skeleton: bool,
) -> AppResult<RecordChanges> {
    write_locked(root, |index| {
        validate(index, module, &fields)?;
        let year = record_year(&fields);
        let id = allocate_id(root, index, module, &year)?;
        fields.insert("title".into(), title_from_fields(&fields, &id).into());
        fields.insert("module".into(), module.into());
        fields.insert("id".into(), id.clone().into());
        let target = match dir {
            Some(dir) => {
                let target = dir.join("index.md");
                if target.try_exists().map_err(stringify)? {
                    return Err(format!("档案已存在，不覆盖：{}", target.display()));
                }
                target
            }
            None => record_path(root, module, &year, &id)?,
        };
        let key = relative_path(root, &target);
        let body = if module == "litigation" {
            litigation_organizer::render_litigation_index_body(&fields, &body)
        } else {
            body
        };
        let main = Write::prepare(root, target, &key, &fields, &body, None)?;
        if matches!(module, "litigation" | "non_litigation") {
            let parent = main.target.parent().unwrap();
            if module == "litigation" && skeleton {
                litigation_organizer::ensure_litigation_case_skeleton(parent, &fields)?;
            }
            for dir in ["notes", "attachments", "events"] {
                fs::create_dir_all(parent.join(dir)).map_err(stringify)?;
            }
        }
        persist(root, index, main, None)
    })
}

pub fn create_record_internal(
    root: &Path,
    module: &str,
    fields: Map<String, Value>,
    body: String,
) -> AppResult<(PathBuf, String)> {
    let result = create(root, module, fields, body)?;
    let main = &result.upserted[0];
    Ok((root.join(main.path.as_deref().unwrap()), main.id.clone()))
}

pub fn update(
    root: &Path,
    path: &str,
    module: &str,
    fields: Map<String, Value>,
    body: String,
    revision: Option<&str>,
) -> AppResult<RecordChanges> {
    update_with_undo(root, path, module, fields, body, revision, None)
}

pub(crate) fn update_with_undo(
    root: &Path,
    path: &str,
    module: &str,
    mut fields: Map<String, Value>,
    body: String,
    revision: Option<&str>,
    undo: Option<&str>,
) -> AppResult<RecordChanges> {
    write_locked(root, |index| {
        let old = existing(root, index, path, revision)?;
        if old.module != module {
            return Err("记录模块已变化，请重读 MD。".into());
        }
        // 保留旧版、自定义以及收件箱的额外字段。身份和自动日程来源不能由表单覆盖。
        for (key, value) in &old.fields {
            if matches!(
                key.as_str(),
                "id" | "module" | "source_record_id" | "source_field" | "_inbox_id"
            ) {
                fields.insert(key.clone(), value.clone());
            } else if !matches!(
                key.as_str(),
                "title" | "contract_id" | "client_id" | "matter_id"
            ) {
                fields.entry(key.clone()).or_insert_with(|| value.clone());
            }
        }
        if let Some(source) = old.fields.get("source_record_id") {
            if fields.get("date") != old.fields.get("date") {
                return Err("自动日程请在来源事项中修改日期。".into());
            }
            fields.insert("matter_id".into(), source.clone());
        }
        fields.insert("id".into(), old.id.clone().into());
        fields.insert("module".into(), module.into());
        validate(index, module, &fields)?;
        fields.insert("title".into(), title_from_fields(&fields, &old.id).into());
        let body = if module == "litigation" && !body.contains("## 案件摘要") {
            litigation_organizer::render_litigation_index_body(&fields, &body)
        } else {
            body
        };
        let main = Write::prepare(
            root,
            safe_join_relative(root, path)?,
            path,
            &fields,
            &body,
            Some(&old),
        )?;
        persist(root, index, main, undo)
    })
}

pub fn delete(root: &Path, path: &str, revision: Option<&str>) -> AppResult<RecordChanges> {
    write_locked(root, |index| {
        let source = existing(root, index, path, revision)?;
        if source.module == "service_contract" {
            let invoices: Vec<_> = index
                .records()
                .filter(|r| {
                    r.module == "invoice"
                        && (r.fields.get("contract_id").and_then(Value::as_str) == Some(&source.id)
                            || (r
                                .fields
                                .get("contract_id")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .is_empty()
                                && r.fields.get("contract_title").and_then(Value::as_str)
                                    == Some(&source.title)))
                })
                .map(|r| format!("{}（{}）", r.title, r.id))
                .collect();
            if !invoices.is_empty() {
                return Err(format!(
                    "合同仍有关联开票记录，请先核对并解除或变更关联：{}",
                    invoices.join("、")
                ));
            }
        }
        // 工作区外的登记项目：只解除链接，文件夹与文件原地保留。
        if crate::projects::is_link_key(source.path.as_deref().unwrap_or("")) {
            let link_id = source
                .path
                .as_deref()
                .unwrap_or_default()
                .strip_prefix('@')
                .and_then(|rest| rest.split('/').next())
                .unwrap_or_default();
            return unlink_locked(root, index, link_id);
        }
        let mut records = vec![source.clone()];
        for linked in linked(index, &source) {
            records.push(existing(
                root,
                index,
                linked.path.as_deref().unwrap(),
                linked.revision.as_deref(),
            )?);
        }
        let trash_id = retire(root, index, &records)?;
        let mut changes = index.apply(vec![], records.into_iter().map(|r| r.id).collect());
        changes.trash_id = Some(trash_id);
        Ok(changes)
    })
}

pub fn restore(root: &Path, trash_id: &str) -> AppResult<RecordChanges> {
    write_locked(root, |index| {
        let restored = trash::restore(root, trash_id, index)?;
        Ok(index.apply(restored, vec![]))
    })
}

/// 解除项目链接：外部文件夹与文件原地保留，自动日程照常回收。
pub(crate) fn unlink_locked(
    root: &Path,
    index: &mut Index,
    link_id: &str,
) -> AppResult<RecordChanges> {
    let key = format!("@{}/index.md", link_id);
    let source = index
        .records()
        .find(|record| record.path.as_deref() == Some(key.as_str()))
        .cloned();
    crate::projects::remove_link(root, link_id)?;
    let mut removed = Vec::new();
    let mut retired = Vec::new();
    if let Some(source) = source {
        removed.push(source.id.clone());
        for event in linked(index, &source) {
            retired.push(existing(
                root,
                index,
                event.path.as_deref().unwrap(),
                event.revision.as_deref(),
            )?);
        }
    }
    if !retired.is_empty() {
        retire(root, index, &retired)?;
    }
    removed.extend(retired.iter().map(|record| record.id.clone()));
    Ok(index.apply(Vec::new(), removed))
}

pub fn unlink_project(root: &Path, link_id: &str) -> AppResult<RecordChanges> {
    write_locked(root, |index| unlink_locked(root, index, link_id))
}

#[test]
fn interrupted_calendar_batch_preserves_external_edits_and_both_versions() {
    let vault = tests::Vault::new();
    let root = &vault.0;
    let fields = serde_json::json!({"title":"项目","delivery_deadline":"2026-12-16"});
    let result = create(
        root,
        "non_litigation",
        fields.as_object().unwrap().clone(),
        "原稿".into(),
    )
    .unwrap();
    let source = &result.upserted[0];
    let event = &result.upserted[1];
    let target = root.join(source.path.as_ref().unwrap());
    let mut changed = source.fields.clone();
    changed.insert("delivery_deadline".into(), "2026-12-19".into());
    // 始终使用生产路径准备改期及清单，模拟第一份文件替换后退出，未执行提交清理。
    with_index(root, |index| {
        let key = source.path.clone().unwrap();
        let main = Write::prepare(root, target.clone(), &key, &changed, "更新稿", Some(source))?;
        let mut writes = Vec::new();
        reconcile_events(root, index, &main.record, &mut writes, &mut Vec::new())?;
        writes.insert(0, main);
        let _pending = prepare_recovery(root, &writes, &[])?.unwrap();
        writes[0].commit()
    })
    .unwrap();
    let external = render_markdown(&changed, "外部修订稿").unwrap();
    fs::write(&target, &external).unwrap();
    let mut snapshot = crate::open_workspace_sync(root.to_string_lossy().into()).unwrap();
    let warning = snapshot.diagnostics.pop().unwrap();
    assert!(warning.message.contains(&source.id));
    let journal = root.join(warning.path.unwrap());
    let data: Value = serde_json::from_slice(&fs::read(&journal).unwrap()).unwrap();
    let changes = data["details"]["writes"].as_array().unwrap();
    assert_eq!(changes.len(), 2);
    assert!(changes[0]["before"].as_str().unwrap().contains("原稿"));
    assert!(changes[0]["after"].as_str().unwrap().contains("更新稿"));
    assert!(changes[1]["after"].as_str().unwrap().contains("2026-12-19"));
    assert_eq!(fs::read_to_string(&target).unwrap(), external);
    assert_eq!(
        read_record(root, event.path.as_deref().unwrap())
            .unwrap()
            .fields["date"],
        "2026-12-16"
    );
    fs::rename(journal, root.join("已核对.json")).unwrap();
    assert!(crate::workspace::load_snapshot(root)
        .unwrap()
        .diagnostics
        .is_empty());
}

#[cfg(test)]
pub(crate) mod tests;
