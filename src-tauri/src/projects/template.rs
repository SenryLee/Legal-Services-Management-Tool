use super::*;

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
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(stringify)?;
    }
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
