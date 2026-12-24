use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::BTreeMap;
use std::fs;
use tauri::Manager;

mod ai;
mod ai_agent;
mod attachments;
mod automations;
mod config;
mod demo;
mod drafting;
mod inbox;
mod litigation_organizer;
mod notes;
mod projects;
mod record_index;
mod records;
mod recovery;
mod skills;
mod template_libraries;
mod tools;
mod trash;
mod workspace;

use records::{create_record_internal, RecordChanges};
use workspace::{
    create_workspace_dirs, escape_table, is_initialized_workspace, load_snapshot,
    normalize_workspace_path, stringify, value_to_string, workspace_config_path, write_json,
};

/// 给子模块用的 path 规范化函数
pub(crate) fn normalize_workspace_path_public(
    workspace_path: &str,
) -> Result<std::path::PathBuf, String> {
    normalize_workspace_path(workspace_path)
}

pub(crate) type AppResult<T> = Result<T, String>;

// ---------------------------------------------------------------------------
// Struct definitions (shared across modules)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AppState {
    #[serde(default)]
    last_workspace: Option<String>,
    #[serde(default)]
    recent_workspaces: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FieldDefinition {
    pub key: String,
    pub label: String,
    #[serde(rename = "type")]
    pub field_type: String,
    pub required: bool,
    pub built_in: bool,
    pub ledger: bool,
    pub filterable: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub options: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub(crate) struct ModuleDefinition {
    pub key: String,
    pub label: String,
    pub description: String,
    pub fields: Vec<FieldDefinition>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AiPolicy {
    pub mode: String,
    pub require_confirmation_before_read: bool,
    pub require_confirmation_before_write: bool,
}

fn default_auto_scan_templates() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DraftingConfig {
    #[serde(default)]
    pub default_free_template_id: String,
    #[serde(default)]
    pub template_dir: String,
    #[serde(default = "default_auto_scan_templates")]
    pub auto_scan_templates: bool,
}

impl Default for DraftingConfig {
    fn default() -> Self {
        Self {
            default_free_template_id: String::new(),
            template_dir: String::new(),
            auto_scan_templates: true,
        }
    }
}

fn default_auto_ensure_index() -> bool {
    true
}

/// 项目文件夹设置：自动建档开关与要盯守的分类文件夹。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectsConfig {
    #[serde(default = "default_auto_ensure_index")]
    pub auto_ensure_index: bool,
    /// 盯守的分类文件夹（绝对路径），里面的新子文件夹自动建档。
    #[serde(default)]
    pub watch_dirs: Vec<String>,
}

impl Default for ProjectsConfig {
    fn default() -> Self {
        Self {
            auto_ensure_index: true,
            watch_dirs: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkspaceConfig {
    pub workspace_name: String,
    pub version: u32,
    pub modules: BTreeMap<String, ModuleDefinition>,
    pub ai_policy: AiPolicy,
    #[serde(default)]
    pub drafting: DraftingConfig,
    #[serde(default)]
    pub projects: ProjectsConfig,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RecordSummary {
    pub id: String,
    pub module: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub date: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    pub fields: Map<String, Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub body: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revision: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkspaceSnapshot {
    pub config: WorkspaceConfig,
    pub records: Vec<RecordSummary>,
    pub workspace_path: String,
    #[serde(default)]
    pub diagnostics: Vec<WorkspaceDiagnostic>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkspaceDiagnostic {
    pub severity: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ConflictHit {
    id: String,
    module: String,
    title: String,
    matched_field: String,
    matched_value: String,
    reason: String,
}

// ---------------------------------------------------------------------------
// 应用级持久化
// ---------------------------------------------------------------------------

#[tauri::command]
fn load_app_state(app: tauri::AppHandle) -> AppState {
    app_state_path(&app)
        .and_then(|path| {
            if !path.exists() {
                return Ok(AppState::default());
            }
            let raw = fs::read_to_string(&path).map_err(stringify)?;
            serde_json::from_str::<AppState>(&raw).map_err(stringify)
        })
        .unwrap_or_default()
}

#[tauri::command]
fn save_app_state(app: tauri::AppHandle, state: AppState) -> AppResult<()> {
    let path = app_state_path(&app)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(stringify)?;
    }
    write_json(&path, &state)
}

fn app_state_path(app: &tauri::AppHandle) -> AppResult<std::path::PathBuf> {
    let dir = app.path().app_config_dir().map_err(stringify)?;
    Ok(dir.join("state.json"))
}

// ---------------------------------------------------------------------------
// Tauri commands
// ---------------------------------------------------------------------------

#[tauri::command]
fn create_workspace(workspace_path: String) -> AppResult<WorkspaceSnapshot> {
    let root = normalize_workspace_path(&workspace_path)?;
    create_workspace_dirs(&root)?;

    let config_path = root.join(".legalbiz").join("config.json");
    if !config_path.exists() {
        write_json(&config_path, &config::default_config(&root))?;
    }

    load_snapshot(&root)
}

#[tauri::command]
async fn open_workspace(workspace_path: String) -> AppResult<WorkspaceSnapshot> {
    tauri::async_runtime::spawn_blocking(move || open_workspace_sync(workspace_path))
        .await
        .map_err(stringify)?
}

fn open_workspace_sync(workspace_path: String) -> AppResult<WorkspaceSnapshot> {
    let root = normalize_workspace_path(&workspace_path)?;
    if !root.exists() {
        return Err(format!("文件夹不存在：{}", root.display()));
    }
    if !root.is_dir() {
        return Err(format!("不是文件夹：{}", root.display()));
    }
    if !is_initialized_workspace(&root) {
        return Err(format!(
            "这不是已初始化的 LegalBiz 工作区：缺少 {}",
            workspace_config_path(&root).display()
        ));
    }
    load_snapshot(&root)
}

#[tauri::command]
fn save_config(workspace_path: String, config: WorkspaceConfig) -> AppResult<WorkspaceConfig> {
    let root = normalize_workspace_path(&workspace_path)?;
    let config_path = root.join(".legalbiz").join("config.json");
    record_index::with_index(&root, |index| {
        write_json(&config_path, &config)?;
        index.config = config.clone();
        Ok(config)
    })
}

#[tauri::command]
async fn refresh_workspace(workspace_path: String) -> AppResult<Option<record_index::Refresh>> {
    let root = normalize_workspace_path(&workspace_path)?;
    tauri::async_runtime::spawn_blocking(move || record_index::refresh(&root))
        .await
        .map_err(stringify)?
}

#[tauri::command]
fn get_record_detail(workspace_path: String, record_path: String) -> AppResult<RecordSummary> {
    let root = normalize_workspace_path(&workspace_path)?;
    workspace::read_record(&root, &record_path)
}

#[tauri::command]
fn search_record_bodies(workspace_path: String, query: String) -> AppResult<Vec<String>> {
    let root = normalize_workspace_path(&workspace_path)?;
    record_index::search_bodies(&root, &query)
}

#[tauri::command]
fn create_record(
    workspace_path: String,
    module_key: String,
    fields: Map<String, Value>,
    body: String,
) -> AppResult<RecordChanges> {
    records::create(
        &normalize_workspace_path(&workspace_path)?,
        &module_key,
        fields,
        body,
    )
}

#[tauri::command]
fn update_record(
    workspace_path: String,
    record_path: String,
    module_key: String,
    fields: Map<String, Value>,
    body: String,
    expected_revision: Option<String>,
) -> AppResult<RecordChanges> {
    let root = normalize_workspace_path(&workspace_path)?;
    records::update(
        &root,
        &record_path,
        &module_key,
        fields,
        body,
        expected_revision.as_deref(),
    )
}

#[tauri::command]
fn delete_record(
    workspace_path: String,
    record_path: String,
    expected_revision: Option<String>,
) -> AppResult<RecordChanges> {
    let root = normalize_workspace_path(&workspace_path)?;
    records::delete(&root, &record_path, expected_revision.as_deref())
}

#[tauri::command]
async fn list_trash(workspace_path: String) -> AppResult<Vec<trash::TrashEntry>> {
    let root = normalize_workspace_path(&workspace_path)?;
    tauri::async_runtime::spawn_blocking(move || trash::list(&root))
        .await
        .map_err(stringify)?
}

#[tauri::command]
fn restore_record(workspace_path: String, trash_id: String) -> AppResult<RecordChanges> {
    records::restore(&normalize_workspace_path(&workspace_path)?, &trash_id)
}

// DEPRECATED: not currently used; superseded by TS-side analyzeClientConflicts.
#[allow(dead_code)]
#[tauri::command]
fn run_conflict_check(records: Vec<RecordSummary>, terms: Vec<String>) -> Vec<ConflictHit> {
    let normalized: Vec<String> = terms
        .into_iter()
        .map(|term| term.trim().to_lowercase())
        .filter(|term| term.chars().count() >= 2)
        .collect();

    let mut hits = Vec::new();
    for record in records {
        for (key, value) in &record.fields {
            let text = value_to_string(value).to_lowercase();
            if let Some(term) = normalized.iter().find(|term| text.contains(term.as_str())) {
                hits.push(ConflictHit {
                    id: record.id.clone(),
                    module: record.module.clone(),
                    title: record.title.clone(),
                    matched_field: key.clone(),
                    matched_value: value_to_string(value),
                    reason: format!("字段\u{201c}{}\u{201d}包含\u{201c}{}\u{201d}", key, term),
                });
                break;
            }
        }
    }

    hits
}

#[tauri::command]
fn generate_ledger_snapshot(
    workspace_path: String,
    month: String,
    ledger_type: String,
) -> AppResult<String> {
    let root = normalize_workspace_path(&workspace_path)?;
    let snapshot = record_index::with_index(&root, |index| Ok(index.snapshot()))?;
    let module = snapshot
        .config
        .modules
        .get(&ledger_type)
        .ok_or_else(|| format!("未知台账类型：{}", ledger_type))?;
    let fields: Vec<&FieldDefinition> = module
        .fields
        .iter()
        .filter(|field| field.ledger && !matches!(field.key.as_str(), "title" | "name"))
        .collect();
    let records: Vec<RecordSummary> = snapshot
        .records
        .into_iter()
        .filter(|record| record.module == ledger_type)
        .filter(|record| record.date.as_deref().unwrap_or("").starts_with(&month))
        .collect();

    let year = month.split('-').next().unwrap_or("unknown");
    let ledgers_dir = root.join("ledgers").join(year);
    fs::create_dir_all(&ledgers_dir).map_err(stringify)?;
    let output_path = ledgers_dir.join(format!("{}-{}.md", month, ledger_type));

    let mut md = String::new();
    md.push_str("---\n");
    md.push_str(&format!(
        "module: ledger\nledger_type: {}\nmonth: {}\n",
        ledger_type, month
    ));
    md.push_str("source: generated_from_single_record_markdown\n---\n\n");
    md.push_str(&format!("# {} {}\n\n", month, module.label));

    md.push_str("| 编号 | 标题 |");
    for field in &fields {
        md.push_str(&format!(" {} |", escape_table(&field.label)));
    }
    md.push('\n');

    md.push_str("| --- | --- |");
    for _ in &fields {
        md.push_str(" --- |");
    }
    md.push('\n');

    for record in &records {
        md.push_str(&format!(
            "| {} | {} |",
            escape_table(&record.id),
            escape_table(&record.title)
        ));
        for field in &fields {
            md.push_str(&format!(
                " {} |",
                escape_table(
                    &record
                        .fields
                        .get(&field.key)
                        .map(value_to_string)
                        .unwrap_or_default(),
                )
            ));
        }
        md.push('\n');
    }

    fs::write(&output_path, md).map_err(stringify)?;
    Ok(output_path.to_string_lossy().to_string())
}

#[tauri::command]
fn workspace_exists(workspace_path: String) -> bool {
    match normalize_workspace_path(&workspace_path) {
        Ok(root) => is_initialized_workspace(&root),
        Err(_) => false,
    }
}

#[tauri::command]
fn seed_demo_records(workspace_path: String) -> AppResult<WorkspaceSnapshot> {
    let root = normalize_workspace_path(&workspace_path)?;
    create_workspace_dirs(&root)?;
    let _ = workspace::read_or_create_config(&root)?;

    for (module_key, fields, body) in demo::demo_seed() {
        create_record_internal(&root, module_key, fields, body)?;
    }

    load_snapshot(&root)
}

#[tauri::command]
fn default_workspace_root() -> String {
    workspace::home_dir()
        .map(|home| home.join("LegalVault").to_string_lossy().to_string())
        .unwrap_or_default()
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            automations::start(app.handle().clone());
            Ok(())
        })
        .manage(ai_agent::AgentSessions::default())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            automations::automation,
            create_workspace,
            open_workspace,
            refresh_workspace,
            get_record_detail,
            search_record_bodies,
            restore_record,
            list_trash,
            save_config,
            create_record,
            update_record,
            delete_record,
            litigation_organizer::scan_litigation_case,
            litigation_organizer::read_litigation_case_file,
            litigation_organizer::propose_litigation_case_plan,
            litigation_organizer::execute_litigation_case_actions,
            run_conflict_check,
            generate_ledger_snapshot,
            workspace_exists,
            default_workspace_root,
            seed_demo_records,
            load_app_state,
            save_app_state,
            ai::load_ai_settings,
            ai::save_ai_settings,
            ai::ai_key_status,
            ai::ai_default_system_prompt,
            ai::ai_chat,
            ai::ai_test,
            ai::load_decision,
            ai::save_decision,
            ai::decide,
            ai::go_models,
            inbox::inbox_import_file,
            inbox::inbox_import_file_by_path,
            inbox::inbox_import_from_bytes,
            inbox::inbox_list_pending,
            inbox::inbox_save_analysis,
            inbox::inbox_confirm_create,
            inbox::inbox_confirm_attach,
            inbox::inbox_skip,
            inbox::inbox_list_processed,
            template_libraries::template_libraries,
            template_libraries::template_rules,
            template_libraries::read_library_template,
            drafting::drafting_read_metadata,
            inbox::inbox_read_file_bytes,
            inbox::inbox_clear_all,
            inbox::inbox_update_pipeline,
            inbox::inbox_update_status,
            notes::note_save,
            notes::note_update,
            notes::note_delete,
            notes::note_list,
            notes::note_read_body,
            notes::note_search,
            notes::note_list_folders,
            notes::note_fulltext_search,
            attachments::record_attachments_dir,
            attachments::list_attachments,
            attachments::add_attachments,
            attachments::delete_attachment,
            attachments::open_path_in_finder,
            drafting::drafting_read_docx,
            drafting::drafting_save_docx,
            drafting::drafting_list_templates,
            drafting::drafting_get_template_dir,
            drafting::drafting_import_template_file,
            drafting::drafting_sync_templates,
            drafting::drafting_save_template,
            drafting::drafting_delete_template,
            drafting::drafting_update_metadata,
            drafting::drafting_save_draft,
            ai::ai_agent_chat,
            ai_agent::ai_agent_run,
            ai_agent::ai_agent_confirm,
            ai_agent::ai_archive_scan,
            ai_agent::ai_archive_execute,
            tools::fs_tools::agent_list_dir,
            tools::fs_tools::agent_read_document,
            tools::fs_tools::agent_stat_file,
            tools::fs_tools::agent_move_file,
            tools::case_tools::agent_get_case_context,
            tools::case_tools::agent_search_records,
            tools::case_tools::agent_update_record_field,
            projects::inspect_project_folder,
            projects::add_project_folder,
            projects::list_project_links,
            skills::list_skills,
            skills::read_skill,
            skills::save_skill,
            skills::toggle_skill,
            skills::delete_skill,
            ai_agent::agent_session_start,
            ai_agent::agent_session_send,
            ai_agent::agent_session_confirm,
            ai_agent::agent_session_end,
            records::undo_assistant,
            projects::create_project_folder,
            projects::remove_project_link,
            projects::relocate_project_link,
            projects::ensure_project_index,
            projects::undo_project_action,
            projects::list_project_files,
            projects::auto_ensure_project_indexes,
            projects::read_index_template,
            projects::save_index_template,
            projects::reset_index_template,
        ])
        .run(tauri::generate_context!())
        .expect("error while running legalbiz app");
}

#[cfg(test)]
mod record_tests;

#[cfg(test)]
mod project_tests;
