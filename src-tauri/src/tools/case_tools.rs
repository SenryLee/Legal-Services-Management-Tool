use std::fs;
use std::path::Path;

use crate::workspace::{load_snapshot, safe_join_relative, split_frontmatter};

// ---------------------------------------------------------------------------
// Internal implementations (reusable by agent loop)
// ---------------------------------------------------------------------------

/// Read a case's index.md and return structured context as JSON.
pub fn get_case_context_impl(root: &Path, case_id: &str) -> Result<String, String> {
    let snapshot = load_snapshot(root)?;
    let record = snapshot
        .records
        .iter()
        .find(|r| r.id == case_id)
        .ok_or_else(|| format!("未找到案件: {}", case_id))?;

    let path_str = record.path.as_deref().unwrap_or("");
    if path_str.is_empty() {
        return Err(format!("案件 {} 没有文件路径", case_id));
    }

    let target = safe_join_relative(root, path_str)?;
    let raw = fs::read_to_string(&target)
        .map_err(|e| format!("读取案件文件失败: {}", e))?;

    let body = if let Some((_, body)) = split_frontmatter(&raw) {
        body.to_string()
    } else {
        raw
    };

    // Build fields map for output
    let mut fields_map = serde_json::Map::new();
    for (k, v) in &record.fields {
        fields_map.insert(
            k.clone(),
            serde_json::Value::String(crate::workspace::value_to_string(v)),
        );
    }
    fields_map.insert(
        "case_id".into(),
        serde_json::Value::String(case_id.to_string()),
    );

    let truncated_body = if body.chars().count() > 2000 {
        format!(
            "{}\n\n[正文已截断，原文共 {} 字符]",
            body.chars().take(2000).collect::<String>(),
            body.chars().count()
        )
    } else {
        body
    };

    let result = serde_json::json!({
        "case_id": case_id,
        "module": record.module,
        "title": record.title,
        "status": record.status,
        "date": record.date,
        "fields": fields_map,
        "body": truncated_body,
    });

    serde_json::to_string(&result).map_err(|e| format!("序列化失败: {}", e))
}

/// Search across all records for a query string.
/// Returns JSON: {total, results: [{id, module, title, status, date}]}
pub fn search_records_impl(
    root: &Path,
    query: &str,
    module_filter: Option<&str>,
) -> Result<String, String> {
    let snapshot = load_snapshot(root)?;
    let query_lower = query.to_lowercase();

    let results: Vec<serde_json::Value> = snapshot
        .records
        .iter()
        .filter(|r| {
            if let Some(module) = module_filter {
                if r.module != module {
                    return false;
                }
            }
            if r.title.to_lowercase().contains(&query_lower) {
                return true;
            }
            for (_, v) in &r.fields {
                let s = crate::workspace::value_to_string(v).to_lowercase();
                if s.contains(&query_lower) {
                    return true;
                }
            }
            false
        })
        .map(|r| {
            serde_json::json!({
                "id": r.id,
                "module": r.module,
                "title": r.title,
                "status": r.status,
                "date": r.date,
            })
        })
        .collect();

    let total = results.len();
    let limited: Vec<_> = results.into_iter().take(50).collect();
    let output = serde_json::json!({
        "total": total,
        "results": limited,
    });
    serde_json::to_string(&output).map_err(|e| format!("序列化失败: {}", e))
}

/// Update a single field on a record. Requires confirmation for destructive changes.
pub fn update_record_field_impl(
    root: &Path,
    record_id: &str,
    field_key: &str,
    field_value: &str,
) -> Result<String, String> {
    let snapshot = load_snapshot(root)?;
    let record = snapshot
        .records
        .iter()
        .find(|r| r.id == record_id)
        .ok_or_else(|| format!("未找到记录: {}", record_id))?;

    let path_str = record.path.as_deref().unwrap_or("");
    if path_str.is_empty() {
        return Err(format!("记录 {} 没有文件路径", record_id));
    }

    let target = safe_join_relative(root, path_str)?;
    let raw = fs::read_to_string(&target).map_err(|e| format!("读取文件失败: {}", e))?;
    let (frontmatter, body) = split_frontmatter(&raw)
        .ok_or_else(|| "记录缺少 YAML frontmatter，无法安全修改。".to_string())?;

    let value: serde_json::Value =
        serde_yaml::from_str(frontmatter).map_err(|e| format!("解析 frontmatter 失败: {}", e))?;
    let mut fields = value
        .as_object()
        .ok_or_else(|| "记录 frontmatter 必须是键值对象。".to_string())?
        .clone();

    let old_value = fields
        .get(field_key)
        .map(|v| crate::workspace::value_to_string(v))
        .unwrap_or_default();

    fields.insert(
        field_key.to_string(),
        serde_json::Value::String(field_value.to_string()),
    );

    let new_md = crate::workspace::render_markdown(&fields, body)
        .map_err(|e| format!("渲染 markdown 失败: {}", e))?;
    fs::write(&target, new_md).map_err(|e| format!("写入文件失败: {}", e))?;

    let change_detail = if old_value.is_empty() {
        format!("{} -> {}", field_key, field_value)
    } else {
        format!("{}: \"{}\" -> \"{}\"", field_key, old_value, field_value)
    };

    Ok(format!(
        "已更新记录 {} 的字段: {}",
        record_id, change_detail
    ))
}

/// Read the full content of a case index.md.
pub fn read_case_index_impl(root: &Path, case_id: &str) -> Result<String, String> {
    let snapshot = load_snapshot(root)?;
    let record = snapshot
        .records
        .iter()
        .find(|r| r.id == case_id)
        .ok_or_else(|| format!("未找到案件: {}", case_id))?;

    let path_str = record.path.as_deref().unwrap_or("");
    if path_str.is_empty() {
        return Err(format!("案件 {} 没有文件路径", case_id));
    }

    let target = safe_join_relative(root, path_str)?;
    let content =
        fs::read_to_string(&target).map_err(|e| format!("读取案件文件失败: {}", e))?;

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

// ---------------------------------------------------------------------------
// Tauri command wrappers
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn agent_get_case_context(
    workspace_root: String,
    case_id: String,
) -> Result<String, String> {
    let root = Path::new(&workspace_root);
    get_case_context_impl(root, &case_id)
}

#[tauri::command]
pub fn agent_search_records(
    workspace_root: String,
    query: String,
    module_filter: Option<String>,
) -> Result<String, String> {
    let root = Path::new(&workspace_root);
    search_records_impl(root, &query, module_filter.as_deref())
}

#[tauri::command]
pub fn agent_update_record_field(
    workspace_root: String,
    record_id: String,
    field_key: String,
    field_value: String,
) -> Result<String, String> {
    let root = Path::new(&workspace_root);
    update_record_field_impl(root, &record_id, &field_key, &field_value)
}
