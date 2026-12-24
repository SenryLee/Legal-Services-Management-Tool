//! 一次删除的业务记录、附件和自动日程共用一份原路径清单。
use crate::attachments::resolve_attachments_dir;
use crate::record_index::Index;
use crate::recovery::Pending;
use crate::workspace::{read_record, safe_join_relative, stringify, write_json};
use crate::{AppResult, RecordSummary};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashEntry {
    pub trash_id: String,
    pub title: String,
    pub id: String,
}

#[derive(Serialize, Deserialize)]
struct Manifest {
    records: Vec<String>,
    items: Vec<String>,
}

fn paths(root: &Path, records: &[RecordSummary]) -> AppResult<Vec<PathBuf>> {
    let mut items = Vec::new();
    for record in records {
        let relative = record.path.as_deref().ok_or("记录缺少路径。")?;
        let target = safe_join_relative(root, relative)?;
        if target.file_name().is_some_and(|name| name == "index.md") {
            items.push(target.parent().ok_or("记录目录无效。")?.to_path_buf());
        } else {
            items.push(target);
            let dir = resolve_attachments_dir(root, relative)?;
            if dir.exists() {
                items.push(dir);
            }
        }
    }
    Ok(items)
}

fn transfer(root: &Path, from: &Path, to: &Path, items: &[PathBuf]) -> AppResult<()> {
    let mut moves = Vec::new();
    for src in items {
        let relative = src.strip_prefix(from).map_err(stringify)?;
        let dest = safe_join_relative(to, &relative.to_string_lossy())?;
        if !src.exists() || dest.try_exists().map_err(stringify)? {
            return Err(format!(
                "{} 不存在或目标路径已占用，未覆盖现有内容。",
                relative.display()
            ));
        }
        fs::create_dir_all(dest.parent().ok_or("目标目录无效。")?).map_err(stringify)?;
        moves.push((src, dest));
    }
    let pending = if moves.len() > 1 {
        let action = if root == from {
            "移入回收目录"
        } else {
            "从回收目录还原"
        };
        let paths: Vec<_> = moves
            .iter()
            .map(|(src, dest)| {
                serde_json::json!({
                    "from": crate::workspace::relative_path(root,src),
                    "to": crate::workspace::relative_path(root,dest),
                })
            })
            .collect();
        Some(Pending::begin(root, action, paths.into())?)
    } else {
        None
    };
    for (n, (src, dest)) in moves.iter().enumerate() {
        if let Err(err) = fs::rename(src, dest) {
            for (original, moved) in moves[..n].iter().rev() {
                if original.try_exists().map_err(stringify)? {
                    return Err(format!(
                        "回滚目标 {} 已被占用，请核对回收清单。",
                        original.display()
                    ));
                }
                fs::rename(moved, original).map_err(|e| {
                    format!("移动失败（{}），回滚失败（{}），请核对回收清单。", err, e)
                })?;
            }
            if let Some(pending) = pending {
                pending.complete();
            }
            return Err(format!("移动失败，已撤销本次操作：{}", err));
        }
    }
    if let Some(pending) = pending {
        pending.complete();
    }
    Ok(())
}

pub fn store(root: &Path, records: &[RecordSummary]) -> AppResult<String> {
    // 兜底：工作区外的登记项目只解除链接，绝不整folder搬进回收站。
    if records.iter().any(|record| {
        record
            .path
            .as_deref()
            .is_some_and(crate::projects::is_link_key)
    }) {
        return Err("工作区外的项目只解除链接，不移动文件夹。".into());
    }
    let items = paths(root, records)?;
    let trash_id = format!(
        "{}-{}",
        chrono::Local::now().format("%Y%m%d-%H%M%S-%f"),
        std::process::id()
    );
    let trash = safe_join_relative(root, &format!(".legalbiz/trash/{}", trash_id))?;
    fs::create_dir_all(trash.parent().unwrap()).map_err(stringify)?;
    fs::create_dir(&trash).map_err(stringify)?;
    let manifest = Manifest {
        records: records
            .iter()
            .map(|r| r.path.as_deref().unwrap().replace('\\', "/"))
            .collect(),
        items: items
            .iter()
            .map(|p| crate::workspace::relative_path(root, p).replace('\\', "/"))
            .collect(),
    };
    write_json(&trash.join("manifest.json"), &manifest)?;
    transfer(root, root, &trash, &items)?;
    Ok(trash_id)
}

fn batch(root: &Path, trash_id: &str) -> AppResult<(PathBuf, Vec<RecordSummary>, Vec<PathBuf>)> {
    if trash_id.is_empty() || !trash_id.bytes().all(|c| c.is_ascii_digit() || c == b'-') {
        return Err("回收编号无效。".into());
    }
    let trash = safe_join_relative(root, &format!(".legalbiz/trash/{}", trash_id))?;
    let manifest: Manifest = serde_json::from_slice(
        &fs::read(safe_join_relative(&trash, "manifest.json")?).map_err(stringify)?,
    )
    .map_err(stringify)?;
    let mut records = Vec::new();
    for relative in manifest.records {
        let record = read_record(&trash, &relative)?;
        if root.join(&relative).exists()
            || records.iter().any(|r: &RecordSummary| r.id == record.id)
        {
            return Err(format!("目标工作区已存在记录 {}，未覆盖。", record.id));
        }
        // 即便原记录不带附件，也不能关联到已存在的同名孤立附件目录。
        if resolve_attachments_dir(root, &relative)?.exists() {
            return Err("目标附件目录已存在，请先核对原件。".into());
        }
        records.push(record);
    }
    let items = paths(&trash, &records)?;
    // 不信任清单中的移动指令。由合法记录推导原件路径，清单只用于核对完整性。
    let actual: Vec<_> = items
        .iter()
        .map(|p| crate::workspace::relative_path(&trash, p).replace('\\', "/"))
        .collect();
    if records.is_empty() || actual != manifest.items {
        return Err("回收清单与当前原件不一致，请先核对附件。".into());
    }
    Ok((trash, records, items))
}

// 只读取拥有完整清单的批次，保留旧版无清单的手工回收目录。
pub fn list(root: &Path) -> AppResult<Vec<TrashEntry>> {
    let dir = safe_join_relative(root, ".legalbiz/trash")?;
    let mut entries = Vec::new();
    if !dir.exists() {
        return Ok(entries);
    }
    for entry in fs::read_dir(dir).map_err(stringify)? {
        let trash_id = entry
            .map_err(stringify)?
            .file_name()
            .to_string_lossy()
            .to_string();
        if let Ok((_, records, _)) = batch(root, &trash_id) {
            let recoverable = crate::record_index::peek(root, |idx| {
                Ok(idx.is_none_or(|index| verify(&records, index).is_ok()))
            })?;
            if !recoverable {
                continue;
            }
            let first = &records[0];
            entries.push(TrashEntry {
                trash_id,
                title: first.title.clone(),
                id: first.id.clone(),
            });
        }
    }
    entries.sort_by(|a, b| b.trash_id.cmp(&a.trash_id));
    Ok(entries)
}

fn verify(records: &[RecordSummary], index: &Index) -> AppResult<()> {
    for record in records {
        if index.contains(&record.id) {
            return Err(format!("目标工作区已存在记录 {}，未覆盖。", record.id));
        }
        if let Some(source) = record
            .fields
            .get("source_record_id")
            .and_then(serde_json::Value::as_str)
        {
            if !records.iter().any(|r| r.id == source) {
                let matter = index.by_id(source)?;
                let field = record
                    .fields
                    .get("source_field")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("");
                if matter.fields.get(field) != record.fields.get("date")
                    || index.records().any(|e| {
                        e.fields.get("source_record_id") == record.fields.get("source_record_id")
                            && e.fields.get("source_field") == record.fields.get("source_field")
                    })
                {
                    return Err("来源事项的日期已改变或提醒已重建，请核对回收目录。".into());
                }
            }
        }
    }
    Ok(())
}

pub fn restore(root: &Path, trash_id: &str, index: &Index) -> AppResult<Vec<RecordSummary>> {
    let (trash, records, items) = batch(root, trash_id)?;
    verify(&records, index)?;
    transfer(root, &trash, root, &items)?;
    Ok(records)
}
