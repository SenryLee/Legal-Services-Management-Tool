use std::fs;
use std::path::Path;

use crate::ai::{self, ChatMessage, ToolCall, ToolDefinition, ToolResult};
use crate::tools::case_tools;
use crate::tools::fs_tools;

// ---------------------------------------------------------------------------
// Agent State & Results
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentState {
    pub messages: Vec<serde_json::Value>,
    pub workspace_root: String,
    pub tools: Vec<ToolDefinition>,
    pub step_count: usize,
    pub max_steps: usize,
    pub require_confirmation: bool,
    pub pending_actions: Vec<ToolCall>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentRunResult {
    pub content: Option<String>,
    pub tool_calls: Vec<ToolCall>,
    pub status: String,
    pub confirmation_required: bool,
    pub pending_actions: Vec<ToolCall>,
    pub step_count: usize,
    /// Full state for resuming after confirmation
    pub agent_state: AgentState,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveAction {
    pub kind: String,
    pub source: String,
    pub target_dir: String,
    pub suggested_name: String,
    pub reasoning: String,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveScanResult {
    pub case_id: String,
    pub plan: Vec<ArchiveAction>,
    pub summary: String,
    pub total_files: usize,
    pub classified_count: usize,
    pub unclassified_count: usize,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveExecuteResult {
    pub executed: usize,
    pub skipped: usize,
    pub log: String,
}

// ---------------------------------------------------------------------------
// Tool Execution
// ---------------------------------------------------------------------------

/// Execute a single tool call and return the result.
fn execute_tool(tool_call: &ToolCall, workspace_root: &str) -> Result<ToolResult, String> {
    execute_tool_impl(tool_call, workspace_root, None)
}

fn execute_tool_impl(
    tool_call: &ToolCall,
    workspace_root: &str,
    apply: Option<(&str, &str)>,
) -> Result<ToolResult, String> {
    let root = Path::new(workspace_root);
    let result = match tool_call.name.as_str() {
        "list_dir" | "agent_list_dir" => {
            let path = tool_call
                .arguments
                .get("path")
                .or_else(|| tool_call.arguments.get("relative_path"))
                .and_then(|v| v.as_str())
                .unwrap_or(".");
            fs_tools::list_dir_impl(root, path)
        }
        "read_document" | "agent_read_document" => {
            let path = tool_call
                .arguments
                .get("path")
                .or_else(|| tool_call.arguments.get("relative_path"))
                .and_then(|v| v.as_str())
                .ok_or_else(|| "缺少参数: path".to_string())?;
            fs_tools::read_document_impl(root, path)
        }
        "stat_file" | "agent_stat_file" => {
            let path = tool_call
                .arguments
                .get("path")
                .or_else(|| tool_call.arguments.get("relative_path"))
                .and_then(|v| v.as_str())
                .ok_or_else(|| "缺少参数: path".to_string())?;
            fs_tools::stat_file_impl(root, path)
        }
        "move_file" | "agent_move_file" => {
            let source = tool_call
                .arguments
                .get("source")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "缺少参数: source".to_string())?;
            let dest = tool_call
                .arguments
                .get("dest")
                .or_else(|| tool_call.arguments.get("destination"))
                .and_then(|v| v.as_str())
                .ok_or_else(|| "缺少参数: dest".to_string())?;
            fs_tools::move_file_impl(root, source, dest)
        }
        "get_case_context" | "agent_get_case_context" => {
            let case_id = tool_call
                .arguments
                .get("case_id")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "缺少参数: case_id".to_string())?;
            case_tools::get_case_context_impl(root, case_id)
        }
        "search_records" | "agent_search_records" => {
            let query = tool_call
                .arguments
                .get("query")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "缺少参数: query".to_string())?;
            let module_filter = tool_call
                .arguments
                .get("module_filter")
                .and_then(|v| v.as_str());
            case_tools::search_records_impl(root, query, module_filter)
        }
        "update_record_field" | "agent_update_record_field" => {
            let record_id = tool_call
                .arguments
                .get("record_id")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "缺少参数: record_id".to_string())?;
            let field_key = tool_call
                .arguments
                .get("field_key")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "缺少参数: field_key".to_string())?;
            let field_value = tool_call
                .arguments
                .get("field_value")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "缺少参数: field_value".to_string())?;
            case_tools::update_record_field_impl(root, record_id, field_key, field_value)
        }
        "propose_record_changes" => {
            let record_id = tool_call
                .arguments
                .get("record_id")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "缺少参数: record_id".to_string())?;
            let changes = tool_call
                .arguments
                .get("field_changes")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            let body_append = tool_call
                .arguments
                .get("body_append")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            propose_changes(root, record_id, &changes, body_append, apply)
        }
        _ => Err(format!("未知工具: {}", tool_call.name)),
    };

    match result {
        Ok(content) => Ok(ToolResult {
            tool_call_id: tool_call.id.clone(),
            content,
            error: None,
        }),
        Err(err) => Ok(ToolResult {
            tool_call_id: tool_call.id.clone(),
            content: String::new(),
            error: Some(err),
        }),
    }
}

/// Check if a tool is dangerous (requires confirmation).
fn is_dangerous_tool(name: &str) -> bool {
    matches!(
        name,
        "move_file"
            | "agent_move_file"
            | "update_record_field"
            | "agent_update_record_field"
            | "propose_record_changes"
    )
}

/// 台账改动提案：预览模式只校验和汇总，确认（apply）后走正式的记录更新。
fn propose_changes(
    root: &Path,
    record_id: &str,
    changes: &[serde_json::Value],
    body_append: &str,
    apply: Option<(&str, &str)>,
) -> Result<String, String> {
    if changes.is_empty() && body_append.trim().is_empty() {
        return Err("提案里没有任何改动。".into());
    }
    let record = crate::workspace::record_by_id(root, record_id)?;
    let mut fields = record.fields.clone();
    let mut summary = Vec::new();
    for change in changes {
        let key = change
            .get("field_key")
            .and_then(|v| v.as_str())
            .ok_or_else(|| "field_changes 里缺少 field_key。".to_string())?;
        if matches!(
            key,
            "id" | "module" | "source_record_id" | "source_field" | "_inbox_id"
        ) {
            return Err(format!(
                "字段 {} 属于记录身份或关联来源，不能由助手修改。",
                key
            ));
        }
        if key.trim().is_empty() {
            return Err("修改字段名不能为空。".into());
        }
        let value = change
            .get("value")
            .filter(|v| v.is_string() || v.is_boolean() || v.is_number())
            .cloned()
            .ok_or("修改内容缺失或格式不正确。")?;
        let old = fields
            .get(key)
            .map(crate::workspace::value_to_string)
            .unwrap_or_default();
        let new = crate::workspace::value_to_string(&value);
        fields.insert(key.to_string(), value);
        summary.push(serde_json::json!({
            "field": key,
            "from": old,
            "to": new,
            "reason": change.get("reason").and_then(|v| v.as_str()).unwrap_or(""),
        }));
    }
    let Some((revision, token)) = apply else {
        return Ok(serde_json::to_string(&serde_json::json!({
            "status": "proposed",
            "record_id": record_id,
            "title": record.title,
            "changes": summary,
            "body_append": body_append,
            "note": "已生成提案，等待用户确认后写入。"
        }))
        .unwrap_or_default());
    };
    if record.revision.as_deref() != Some(revision) {
        return Err("提案生成后档案已改变，请重读并重新提案。".into());
    }
    if record.module == "client" && fields.get("name") != record.fields.get("name") {
        fields.remove("title");
    }
    let mut body = record.body.clone().unwrap_or_default();
    if !body_append.trim().is_empty() {
        if !body.ends_with('\n') {
            body.push('\n');
        }
        body.push_str(&format!(
            "\n## 助手记录 {}\n\n{}\n",
            chrono::Local::now().format("%Y-%m-%d %H:%M"),
            body_append.trim()
        ));
    }
    crate::records::update_with_undo(
        root,
        record.path.as_deref().ok_or("记录缺少路径。")?,
        &record.module,
        fields,
        body,
        Some(revision),
        Some(token),
    )?;
    let applied: Vec<String> = summary
        .iter()
        .map(|item| {
            format!(
                "{}：{} → {}",
                item["field"].as_str().unwrap_or(""),
                item["from"].as_str().unwrap_or(""),
                item["to"].as_str().unwrap_or("")
            )
        })
        .collect();
    Ok(format!(
        "已写入 {}（{}）{}。",
        record_id,
        applied.join("；"),
        if body_append.trim().is_empty() {
            ""
        } else {
            "，并追加办案记录"
        }
    ))
}

/// Build assistant message with tool calls (OpenAI format).
fn build_assistant_tool_message(tool_calls: &[ToolCall], text: Option<&str>) -> serde_json::Value {
    let oai_tool_calls: Vec<serde_json::Value> = tool_calls
        .iter()
        .map(|tc| {
            serde_json::json!({
                "id": tc.id,
                "type": "function",
                "function": {
                    "name": tc.name,
                    "arguments": serde_json::to_string(&tc.arguments).unwrap_or_default(),
                }
            })
        })
        .collect();

    let mut msg = serde_json::json!({
        "role": "assistant",
        "content": text.unwrap_or(""),
    });
    if !oai_tool_calls.is_empty() {
        msg["tool_calls"] = serde_json::json!(oai_tool_calls);
    }
    msg
}

/// Build tool result message (OpenAI format).
fn build_tool_result_message(result: &ToolResult) -> serde_json::Value {
    let mut msg = serde_json::json!({
        "role": "tool",
        "tool_call_id": result.tool_call_id,
        "content": result.content,
    });
    if let Some(ref err) = result.error {
        msg["content"] = serde_json::json!(format!("错误: {}", err));
    }
    msg
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

/// Run the ReAct agent loop with tool calling and confirmation gates.
#[tauri::command]
pub async fn ai_agent_run(
    workspace_root: String,
    messages: Vec<ChatMessage>,
    tools: Vec<ToolDefinition>,
    system_prompt: Option<String>,
    max_steps: Option<usize>,
    require_confirmation: Option<bool>,
    app_handle: tauri::AppHandle,
) -> Result<AgentRunResult, String> {
    let settings = ai::request_settings(&app_handle)?;
    let max_steps = max_steps.unwrap_or(20).min(20);
    let root = crate::normalize_workspace_path_public(&workspace_root)?;
    if !crate::workspace::is_initialized_workspace(&root) {
        return Err("请先打开工作区。".into());
    }
    let policy = crate::workspace::read_or_create_config(&root)?.ai_policy;
    let require_confirmation =
        policy.require_confirmation_before_write || require_confirmation.unwrap_or(true);

    // Build initial conversation messages
    let mut conv_messages: Vec<serde_json::Value> = Vec::new();
    if let Some(sys) = &system_prompt {
        if !sys.trim().is_empty() {
            conv_messages.push(serde_json::json!({
                "role": "system",
                "content": sys,
            }));
        }
    }
    for m in &messages {
        let mut msg = serde_json::json!({
            "role": m.role,
            "content": m.content,
        });
        if let Some(ref tc) = m.tool_calls {
            let oai_tool_calls: Vec<serde_json::Value> = tc
                .iter()
                .map(|t| {
                    serde_json::json!({
                        "id": t.id,
                        "type": "function",
                        "function": {
                            "name": t.name,
                            "arguments": serde_json::to_string(&t.arguments).unwrap_or_default(),
                        }
                    })
                })
                .collect();
            msg["tool_calls"] = serde_json::json!(oai_tool_calls);
        }
        if let Some(ref tci) = m.tool_call_id {
            msg["tool_call_id"] = serde_json::json!(tci);
        }
        if let Some(ref nm) = m.name {
            msg["name"] = serde_json::json!(nm);
        }
        conv_messages.push(msg);
    }

    // Run the ReAct loop
    run_agent_loop(
        settings,
        conv_messages,
        tools,
        workspace_root,
        0,
        max_steps,
        require_confirmation,
    )
    .await
}

/// Confirm or reject pending dangerous actions and continue the agent run.
#[tauri::command]
pub async fn ai_agent_confirm(
    agent_state: AgentState,
    confirmed: bool,
    app_handle: tauri::AppHandle,
) -> Result<AgentRunResult, String> {
    let settings = ai::request_settings(&app_handle)?;
    let mut conv_messages = agent_state.messages;

    if confirmed {
        // Execute pending actions
        for tc in &agent_state.pending_actions {
            let result = execute_tool(tc, &agent_state.workspace_root)?;
            // Build assistant message with the tool call
            conv_messages.push(build_assistant_tool_message(std::slice::from_ref(tc), None));
            // Build tool result message
            conv_messages.push(build_tool_result_message(&result));
        }
    } else {
        // User rejected — add a user message indicating rejection
        conv_messages.push(serde_json::json!({
            "role": "user",
            "content": "用户拒绝了上次建议的操作。请尝试其他方法或跳过该操作继续任务。",
        }));
    }

    run_agent_loop(
        settings,
        conv_messages,
        agent_state.tools,
        agent_state.workspace_root,
        agent_state.step_count + 1,
        agent_state.max_steps,
        agent_state.require_confirmation,
    )
    .await
}

/// Core ReAct loop.
async fn run_agent_loop(
    settings: crate::ai::AiSettings,
    mut conv_messages: Vec<serde_json::Value>,
    tools: Vec<ToolDefinition>,
    workspace_root: String,
    start_step: usize,
    max_steps: usize,
    require_confirmation: bool,
) -> Result<AgentRunResult, String> {
    let mut step_count = start_step;
    let mut all_tool_calls: Vec<ToolCall> = Vec::new();

    loop {
        if step_count >= max_steps {
            return Ok(AgentRunResult {
                content: Some(format!(
                    "已达到最大步骤数限制（{}步），已中止。当前已执行 {} 次工具调用。",
                    max_steps,
                    all_tool_calls.len()
                )),
                tool_calls: all_tool_calls,
                status: "completed".into(),
                confirmation_required: false,
                pending_actions: vec![],
                step_count,
                agent_state: AgentState {
                    messages: conv_messages,
                    workspace_root,
                    tools,
                    step_count,
                    max_steps,
                    require_confirmation,
                    pending_actions: vec![],
                },
            });
        }

        // Call LLM with tools (use internal function to avoid lossy ChatMessage conversion)
        let result = crate::ai::call_llm_with_tools(
            settings.clone(),
            &conv_messages,
            &tools,
            Some("auto".to_string()),
        )
        .await
        .map_err(|e| format!("AI 调用失败: {}", e))?;

        if result.tool_calls.is_empty() {
            if let Some(text) = &result.content {
                conv_messages.push(serde_json::json!({"role":"assistant","content":text}));
            }
            // No tool calls — text response is the final answer
            return Ok(AgentRunResult {
                content: result.content,
                tool_calls: all_tool_calls,
                status: "completed".into(),
                confirmation_required: false,
                pending_actions: vec![],
                step_count,
                agent_state: AgentState {
                    messages: conv_messages,
                    workspace_root,
                    tools,
                    step_count,
                    max_steps,
                    require_confirmation,
                    pending_actions: vec![],
                },
            });
        }

        if let Some(unknown) = result
            .tool_calls
            .iter()
            .find(|tc| !tools.iter().any(|tool| tool.name == tc.name))
        {
            return Err(format!("拒绝未声明的工具：{}", unknown.name));
        }
        // Check for dangerous tools requiring confirmation
        let policy = crate::workspace::read_or_create_config(Path::new(&workspace_root))?.ai_policy;
        let has_dangerous = result.tool_calls.iter().any(|tc| {
            if tc.name == "resolve_templates" {
                true
            } else if is_dangerous_tool(&tc.name) {
                require_confirmation || policy.require_confirmation_before_write
            } else {
                policy.require_confirmation_before_read
            }
        });

        if has_dangerous {
            return Ok(AgentRunResult {
                content: result.content,
                tool_calls: all_tool_calls.clone(),
                status: "awaiting_confirmation".into(),
                confirmation_required: true,
                pending_actions: result.tool_calls.clone(),
                step_count,
                agent_state: AgentState {
                    messages: conv_messages,
                    workspace_root,
                    tools,
                    step_count,
                    max_steps,
                    require_confirmation,
                    pending_actions: result.tool_calls,
                },
            });
        }

        // Execute all tool calls
        let assistant_msg =
            build_assistant_tool_message(&result.tool_calls, result.content.as_deref());
        conv_messages.push(assistant_msg);

        for tc in &result.tool_calls {
            let tool_result = execute_tool(tc, &workspace_root)?;
            conv_messages.push(build_tool_result_message(&tool_result));
        }

        all_tool_calls.extend(result.tool_calls);
        step_count += 1;
    }
}

// ---------------------------------------------------------------------------
// Archive Agent — AI-powered folder scanning and classification
// ---------------------------------------------------------------------------

const ARCHIVE_SYSTEM_PROMPT: &str = r#"你是法律案件文件整理助手。你会收到案件信息和文件列表（含文件内容摘要），请为每个文件做出分类和整理建议。

案件根目录结构：
- 01案件总表/    （案件基本信息）
- 02程序进展/    （按程序阶段分子目录）
- 03案件材料/
  - 裁判文书/
  - 法院通知/
  - 起诉材料/
  - 答辩材料/
  - 证据材料/
  - 待人工确认/
- 04工作产出/
  - 代理意见/
  - 庭审提纲/
  - 质证意见/
  - 法律研究/
  - 其他产出/
- 05沟通记录/
  - 客户沟通/
  - 法院沟通/
  - 内部沟通/
- 06待办与期限/
- 07归档区/

规则：
1. 根据文件名和内容判断文件类型
2. 建议标准化的中文文件名（包含日期如可识别）
3. 建议目标子目录
4. 无法判断的标记为"待人工确认"
5. 严格按 JSON 格式输出，不要额外解释

输出格式：
{
  "actions": [
    {
      "kind": "move",
      "source": "当前文件路径（相对案件根目录）",
      "target_dir": "目标子目录路径",
      "suggested_name": "建议标准文件名",
      "reasoning": "判断依据（中文，20字内）"
    }
  ],
  "summary": "本次扫描总结（中文）"
}"#;

/// AI-powered archive scan: analyzes files in a case folder and proposes a classification plan.
#[tauri::command]
pub async fn ai_archive_scan(
    workspace_root: String,
    case_root: String,
    module_type: String,
    app_handle: tauri::AppHandle,
) -> Result<ArchiveScanResult, String> {
    if !matches!(module_type.as_str(), "litigation" | "non_litigation") {
        return Err("仅支持整理案件或非诉事项。".into());
    }
    let settings = ai::request_settings(&app_handle)?;
    let root = Path::new(&workspace_root);

    // Resolve case root
    let case_path = crate::workspace::safe_join_relative(root, &case_root)?;
    if !case_path.exists() {
        return Err(format!("案件目录不存在: {}", case_root));
    }

    // 1. Get case context
    let case_id = case_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(&case_root)
        .to_string();
    let case_context = case_tools::get_case_context_impl(root, &case_id)
        .unwrap_or_else(|_| format!("{{\"case_id\": \"{}\"}}", case_id));

    // 2. Scan all files in case directory (excluding system files)
    let scan_result = fs_tools::scan_folder_impl(root, &case_root)?;
    let files: Vec<serde_json::Value> = serde_json::from_str(&scan_result).unwrap_or_default();
    let total_files = files.len();

    if total_files == 0 {
        return Ok(ArchiveScanResult {
            case_id,
            plan: vec![],
            summary: "案件目录中没有待整理文件。".into(),
            total_files: 0,
            classified_count: 0,
            unclassified_count: 0,
        });
    }

    // 3. Read file contents (capped)
    let mut file_infos = Vec::new();
    for file in &files {
        let path = file["path"].as_str().unwrap_or("");
        let name = file["name"].as_str().unwrap_or("");
        let size = file["size"].as_u64().unwrap_or(0);

        let content = fs_tools::read_document_impl(root, path)
            .unwrap_or_else(|e| format!("[无法读取: {}]", e));

        file_infos.push(serde_json::json!({
            "path": path,
            "name": name,
            "size": size,
            "content_preview": if content.chars().count() > 3000 {
                format!("{}...",content.chars().take(3000).collect::<String>())
            } else {
                content
            },
        }));
    }

    // 4. Build prompt
    let user_prompt = format!(
        r#"案件信息：
{}

文件列表（{} 个文件）：
{}

请分析以上文件并提出分类整理计划。只输出 JSON，不要 markdown 代码块包裹。"#,
        case_context,
        total_files,
        serde_json::to_string_pretty(&file_infos).unwrap_or_default(),
    );

    let messages = vec![
        ChatMessage {
            role: "system".into(),
            content: ARCHIVE_SYSTEM_PROMPT.into(),
            tool_calls: None,
            tool_call_id: None,
            name: None,
        },
        ChatMessage {
            role: "user".into(),
            content: user_prompt,
            tool_calls: None,
            tool_call_id: None,
            name: None,
        },
    ];

    // 5. Call LLM (single turn, no tools needed — LLM produces JSON directly)
    let result = crate::ai::ai_agent_chat(
        app_handle,
        settings,
        messages,
        vec![],
        Some("none".to_string()),
    )
    .await
    .map_err(|e| format!("AI 调用失败: {}", e))?;

    let response_text = result.content.unwrap_or_default();

    // 6. Parse JSON from response
    let plan: Vec<ArchiveAction> = parse_archive_plan(&response_text).unwrap_or_else(|err| {
        vec![ArchiveAction {
            kind: "skip".into(),
            source: String::new(),
            target_dir: String::new(),
            suggested_name: String::new(),
            reasoning: format!("AI 响应解析失败: {}", err),
        }]
    });

    let classified_count = plan.iter().filter(|a| a.kind != "skip").count();
    let unclassified_count = plan.len() - classified_count;

    // Extract summary from response
    let summary = if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(&response_text) {
        parsed["summary"]
            .as_str()
            .unwrap_or("AI 分析完成。")
            .to_string()
    } else {
        "AI 分析完成（响应格式非标准 JSON）。".into()
    };

    Ok(ArchiveScanResult {
        case_id,
        plan,
        summary,
        total_files,
        classified_count,
        unclassified_count,
    })
}

/// Parse the archive plan from LLM response text.
fn parse_archive_plan(text: &str) -> Result<Vec<ArchiveAction>, String> {
    let trimmed = text.trim();

    // Direct parse
    if let Ok(val) = serde_json::from_str::<serde_json::Value>(trimmed) {
        if let Some(actions) = val["actions"].as_array() {
            return actions
                .iter()
                .map(|a| {
                    Ok(ArchiveAction {
                        kind: a["kind"].as_str().unwrap_or("move").to_string(),
                        source: a["source"].as_str().unwrap_or("").to_string(),
                        target_dir: a["target_dir"].as_str().unwrap_or("").to_string(),
                        suggested_name: a["suggested_name"].as_str().unwrap_or("").to_string(),
                        reasoning: a["reasoning"].as_str().unwrap_or("").to_string(),
                    })
                })
                .collect();
        }
    }

    // Try extracting JSON from markdown code block
    if let Some(fenced) = trimmed.find("```json").or_else(|| trimmed.find("```")) {
        let after_fence = &trimmed[fenced..];
        if let Some(start) = after_fence.find('\n') {
            let content = &after_fence[start + 1..];
            if let Some(end) = content.find("```") {
                let inner = &content[..end];
                if let Ok(val) = serde_json::from_str::<serde_json::Value>(inner) {
                    if let Some(actions) = val["actions"].as_array() {
                        return actions
                            .iter()
                            .map(|a| {
                                Ok(ArchiveAction {
                                    kind: a["kind"].as_str().unwrap_or("move").to_string(),
                                    source: a["source"].as_str().unwrap_or("").to_string(),
                                    target_dir: a["target_dir"].as_str().unwrap_or("").to_string(),
                                    suggested_name: a["suggested_name"]
                                        .as_str()
                                        .unwrap_or("")
                                        .to_string(),
                                    reasoning: a["reasoning"].as_str().unwrap_or("").to_string(),
                                })
                            })
                            .collect();
                    }
                }
            }
        }
    }

    // Find first { } block
    if let Some(start) = trimmed.find('{') {
        let mut depth = 0;
        let mut in_string = false;
        let mut escape = false;
        for (i, ch) in trimmed[start..].char_indices() {
            if in_string {
                if escape {
                    escape = false;
                } else if ch == '\\' {
                    escape = true;
                } else if ch == '"' {
                    in_string = false;
                }
                continue;
            }
            if ch == '"' {
                in_string = true;
                continue;
            }
            if ch == '{' {
                depth += 1;
            } else if ch == '}' {
                depth -= 1;
                if depth == 0 {
                    let candidate = &trimmed[start..start + i + 1];
                    if let Ok(val) = serde_json::from_str::<serde_json::Value>(candidate) {
                        if let Some(actions) = val["actions"].as_array() {
                            return actions
                                .iter()
                                .map(|a| {
                                    Ok(ArchiveAction {
                                        kind: a["kind"].as_str().unwrap_or("move").to_string(),
                                        source: a["source"].as_str().unwrap_or("").to_string(),
                                        target_dir: a["target_dir"]
                                            .as_str()
                                            .unwrap_or("")
                                            .to_string(),
                                        suggested_name: a["suggested_name"]
                                            .as_str()
                                            .unwrap_or("")
                                            .to_string(),
                                        reasoning: a["reasoning"]
                                            .as_str()
                                            .unwrap_or("")
                                            .to_string(),
                                    })
                                })
                                .collect();
                        }
                    }
                    break;
                }
            }
        }
    }

    Err(format!(
        "无法从响应中解析归档计划：{}",
        truncate_str(text, 500)
    ))
}

/// Execute the archive plan: move files according to the classification plan.
#[tauri::command]
pub fn ai_archive_execute(
    workspace_root: String,
    case_root: String,
    actions: Vec<ArchiveAction>,
) -> Result<ArchiveExecuteResult, String> {
    let root = Path::new(&workspace_root);
    let case_path = crate::workspace::safe_join_relative(root, &case_root)?;
    if !case_path.exists() {
        return Err(format!("案件目录不存在: {}", case_root));
    }

    let mut executed = 0usize;
    let mut skipped = 0usize;
    let mut log_lines: Vec<String> = Vec::new();
    let now = chrono::Local::now().format("%Y-%m-%d %H:%M").to_string();

    log_lines.push(format!("## 归档执行 {}", now));

    for action in &actions {
        match action.kind.as_str() {
            "move" => {
                if action.source.is_empty() || action.target_dir.is_empty() {
                    log_lines.push(format!(
                        "- 跳过 {}：缺少来源或目标路径",
                        action.suggested_name
                    ));
                    skipped += 1;
                    continue;
                }

                let source_rel = format!("{}/{}", case_root, action.source.trim_start_matches('/'));
                let dest_rel = format!(
                    "{}/{}/{}",
                    case_root,
                    action.target_dir.trim_start_matches('/'),
                    action.suggested_name
                );

                match fs_tools::move_file_impl(root, &source_rel, &dest_rel) {
                    Ok(_msg) => {
                        log_lines.push(format!(
                            "- 移动 {} -> {}：{}",
                            action.source, dest_rel, action.reasoning
                        ));
                        executed += 1;
                    }
                    Err(err) => {
                        log_lines.push(format!(
                            "- 失败 {}：{}（原因：{}）",
                            action.source, action.reasoning, err
                        ));
                        skipped += 1;
                    }
                }
            }
            "rename" => {
                if action.source.is_empty() || action.suggested_name.is_empty() {
                    log_lines.push(format!(
                        "- 跳过 {}：缺少来源或新名称",
                        action.suggested_name
                    ));
                    skipped += 1;
                    continue;
                }

                let source_rel = format!("{}/{}", case_root, action.source.trim_start_matches('/'));
                // Keep in same directory, rename only
                let parent = Path::new(&action.source)
                    .parent()
                    .map(|p| p.to_string_lossy().to_string())
                    .unwrap_or_default();
                let dest_rel = format!("{}/{}/{}", case_root, parent, action.suggested_name);

                match fs_tools::move_file_impl(root, &source_rel, &dest_rel) {
                    Ok(_msg) => {
                        log_lines.push(format!("- 重命名 {}：{}", action.source, action.reasoning));
                        executed += 1;
                    }
                    Err(err) => {
                        log_lines.push(format!(
                            "- 失败 {}：{}（原因：{}）",
                            action.source, action.reasoning, err
                        ));
                        skipped += 1;
                    }
                }
            }
            _ => {
                log_lines.push(format!(
                    "- 跳过 {}：{}（操作类型: {}）",
                    action.suggested_name, action.reasoning, action.kind
                ));
                skipped += 1;
            }
        }
    }

    log_lines.push(format!(
        "\n执行完成：成功 {} 项，跳过 {} 项。",
        executed, skipped
    ));

    // Write execution log
    let log_content = log_lines.join("\n");
    let log_path = format!("{}/07归档区/整理日志.md", case_root);
    append_execution_log(root, &log_path, &log_content)?;

    Ok(ArchiveExecuteResult {
        executed,
        skipped,
        log: log_content,
    })
}

/// Append a section to the execution log markdown.
fn append_execution_log(root: &Path, relative_log_path: &str, content: &str) -> Result<(), String> {
    let log_path = crate::workspace::safe_join_relative(root, relative_log_path)?;

    if let Some(parent) = log_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建日志目录失败: {}", e))?;
    }

    let mut current = if log_path.exists() {
        fs::read_to_string(&log_path).map_err(crate::stringify)?
    } else {
        String::new()
    };
    if !current.ends_with('\n') {
        current.push('\n');
    }
    current.push_str(&format!("\n{}\n", content));
    crate::workspace::atomic_write(&log_path, current)
}

fn truncate_str(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        text.to_string()
    } else {
        let mut s: String = text.chars().take(max).collect();
        s.push('…');
        s
    }
}

// ---------------------------------------------------------------------------
// Sessions — 会话状态保存在 Rust 侧，前端只持会话号
// ---------------------------------------------------------------------------

pub struct AgentSessions {
    inner: std::sync::Mutex<std::collections::HashMap<String, SessionData>>,
}

#[derive(Clone)]
struct SessionData {
    batch: String,
    messages: Vec<serde_json::Value>,
    workspace_root: String,
    tools: Vec<ToolDefinition>,
    step_count: usize,
    max_steps: usize,
    require_confirmation: bool,
    pending_actions: Vec<ToolCall>,
}

impl Default for AgentSessions {
    fn default() -> Self {
        Self {
            inner: std::sync::Mutex::new(std::collections::HashMap::new()),
        }
    }
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionStart {
    pub session_id: String,
    pub skills_loaded: Vec<String>,
}

pub(crate) fn new_session_id() -> String {
    static SERIAL: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    format!(
        "s-{}-{}",
        chrono::Local::now().format("%Y%m%d%H%M%S%f"),
        SERIAL.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
    )
}

fn take_session(sessions: &AgentSessions, session_id: &str) -> Result<SessionData, String> {
    sessions
        .inner
        .lock()
        .map_err(crate::workspace::stringify)?
        .get(session_id)
        .cloned()
        .ok_or_else(|| "会话不存在或已结束，请重新开始对话。".to_string())
}

fn put_session(
    sessions: &AgentSessions,
    session_id: &str,
    state: AgentState,
) -> Result<String, String> {
    let batch = new_session_id();
    let data = SessionData {
        batch: batch.clone(),
        messages: state.messages,
        workspace_root: state.workspace_root,
        tools: state.tools,
        step_count: state.step_count,
        max_steps: state.max_steps,
        require_confirmation: state.require_confirmation,
        pending_actions: state.pending_actions,
    };
    let mut sessions = sessions.inner.lock().map_err(crate::workspace::stringify)?;
    *sessions.get_mut(session_id).ok_or("会话已结束。")? = data;
    Ok(batch)
}

/// 开始一个会话：后端组装系统提示（含已启用技能与项目上下文）和工具清单。
#[tauri::command]
pub fn agent_session_start(
    workspace_root: String,
    project_path: Option<String>,
    selected_skills: Vec<String>,
    state: tauri::State<AgentSessions>,
) -> crate::AppResult<SessionStart> {
    let root = crate::normalize_workspace_path_public(&workspace_root)?;
    if !crate::workspace::is_initialized_workspace(&root) {
        return Err("请先打开工作区。".into());
    }
    let prompt =
        crate::skills::compose_system_prompt(&root, project_path.as_deref(), &selected_skills)?;
    let skills_loaded = crate::skills::enabled_skill_ids(&root, false, &selected_skills);
    let session_id = new_session_id();
    state
        .inner
        .lock()
        .map_err(crate::workspace::stringify)?
        .insert(
            session_id.clone(),
            SessionData {
                batch: String::new(),
                messages: vec![serde_json::json!({
                    "role": "system",
                    "content": prompt,
                })],
                workspace_root: root.to_string_lossy().into(),
                tools: crate::skills::tool_definitions(),
                step_count: 0,
                max_steps: 20,
                require_confirmation: true,
                pending_actions: Vec::new(),
            },
        );
    Ok(SessionStart {
        session_id,
        skills_loaded,
    })
}

/// 发送一条消息并运行助手循环。
#[tauri::command]
pub async fn agent_session_send(
    session_id: String,
    content: String,
    app_handle: tauri::AppHandle,
    state: tauri::State<'_, AgentSessions>,
) -> Result<serde_json::Value, String> {
    let mut settings = ai::request_settings(&app_handle)?;
    settings.session = session_id.clone();
    let session = take_session(&state, &session_id)?;
    let root = Path::new(&session.workspace_root).to_path_buf();
    if !crate::workspace::is_initialized_workspace(&root) {
        return Err("工作区已移动或关闭，请重新开始对话。".into());
    }
    if !session.pending_actions.is_empty() {
        return Err("请先处理当前提案。".into());
    }
    let mut messages = session.messages;
    if !content.is_empty() {
        messages.push(serde_json::json!({"role":"user","content":content}));
    }
    let result = run_agent_loop(
        settings,
        messages,
        session.tools.clone(),
        session.workspace_root.clone(),
        if content.is_empty() {
            session.step_count
        } else {
            0
        },
        session.max_steps,
        session.require_confirmation,
    )
    .await?;
    let batch = put_session(&state, &session_id, result.agent_state)?;
    Ok(
        serde_json::json!({"batch":batch,"content":result.content,"pendingActions":result.pending_actions}),
    )
}

#[derive(serde::Deserialize)]
pub struct Approval {
    index: usize,
    templates: Option<String>,
    revision: Option<String>,
}

#[derive(serde::Serialize)]
pub struct Outcome {
    message: String,
    written: bool,
    undo: Option<String>,
}

// 先消费本批确认，再执行本地动作。后续模型请求仅继续对话，不能重放已执行的写入。
fn apply_batch(
    session: &mut SessionData,
    batch: &str,
    approved: &[Approval],
) -> Result<Vec<Outcome>, String> {
    if batch != session.batch || session.pending_actions.is_empty() {
        return Err("这批提案已处理或已失效。".into());
    }
    if !crate::workspace::is_initialized_workspace(Path::new(&session.workspace_root)) {
        return Err("工作区路径已失效。".into());
    }
    let actions = std::mem::take(&mut session.pending_actions);
    session
        .messages
        .push(build_assistant_tool_message(&actions, None));
    let mut outcomes = Vec::new();
    for (i, call) in actions.iter().enumerate() {
        let token = new_session_id();
        let write = call.name == "propose_record_changes";
        let result = match approved.iter().find(|a| a.index == i) {
            None => Err("用户未批准，已跳过。".into()),
            Some(a) if call.name == "resolve_templates" => a
                .templates
                .as_ref()
                .filter(|text| text.len() <= 32000)
                .map(|text| ToolResult {
                    tool_call_id: call.id.clone(),
                    content: text.clone(),
                    error: None,
                })
                .ok_or_else(|| "模板查询缺失或过长，请缩小范围。".into()),
            Some(a) if write => match &a.revision {
                Some(rev) => execute_tool_impl(call, &session.workspace_root, Some((rev, &token))),
                None => Err("记录版本缺失，请刷新。".into()),
            },
            Some(_)
                if matches!(
                    call.name.as_str(),
                    "list_dir"
                        | "stat_file"
                        | "read_document"
                        | "get_case_context"
                        | "search_records"
                ) =>
            {
                execute_tool(call, &session.workspace_root)
            }
            _ => Err("操作不在可确认范围内。".into()),
        }
        .unwrap_or_else(|error| ToolResult {
            tool_call_id: call.id.clone(),
            content: String::new(),
            error: Some(error),
        });
        session.messages.push(build_tool_result_message(&result));
        let written = write && result.error.is_none();
        let label = call.arguments["record_id"].as_str().unwrap_or(&call.name);
        let message = match result.error {
            Some(error) => format!("{}：{}", label, error),
            None if call.name == "resolve_templates" => format!("模板匹配 · {}", result.content),
            None if write => result.content,
            None => format!("{} 已读取。", label),
        };
        outcomes.push(Outcome {
            message,
            written,
            undo: written.then_some(token),
        });
    }
    session.step_count += 1;
    Ok(outcomes)
}

#[tauri::command]
pub fn agent_session_confirm(
    session_id: String,
    batch: String,
    approved: Vec<Approval>,
    state: tauri::State<AgentSessions>,
) -> Result<Vec<Outcome>, String> {
    let mut sessions = state.inner.lock().map_err(crate::workspace::stringify)?;
    let session = sessions.get_mut(&session_id).ok_or("会话已结束。")?;
    apply_batch(session, &batch, &approved)
}

#[tauri::command]
pub fn agent_session_end(
    session_id: String,
    state: tauri::State<AgentSessions>,
) -> Result<(), String> {
    state
        .inner
        .lock()
        .map_err(crate::workspace::stringify)?
        .remove(&session_id);
    Ok(())
}

#[cfg(test)]
mod session_tests {
    use super::*;
    use crate::{record_tests::Vault, records, workspace::record_by_id};
    use serde_json::json;

    #[test]
    fn approvals_are_selective_versioned_single_use_and_reversible() {
        let vault = Vault::new();
        let root = &vault.0;
        let create = || {
            records::create(
                root,
                "litigation",
                json!({"title":"同名案件"}).as_object().unwrap().clone(),
                "原文".into(),
            )
            .unwrap()
            .upserted
            .remove(0)
        };
        let a = create();
        let b = create();
        let proposal = |id: &str, date: &str| ToolCall {
            id: id.into(),
            name: "propose_record_changes".into(),
            arguments: json!({"record_id":id, "body_append":"追加一次",
                "field_changes":[{"field_key":"hearing_date","value":date}]}),
        };
        let mut session = SessionData {
            batch: "round".into(),
            messages: vec![],
            workspace_root: root.to_string_lossy().into(),
            tools: vec![],
            step_count: 0,
            max_steps: 20,
            require_confirmation: true,
            pending_actions: vec![proposal(&a.id, "2026-03-01"), proposal(&b.id, "2026-03-02")],
        };
        let approve = || Approval {
            index: 0,
            revision: a.revision.clone(),
            templates: None,
        };
        assert!(apply_batch(&mut session, "expired", &[approve()]).is_err());
        let result = apply_batch(&mut session, "round", &[approve()]).unwrap();
        assert!(result[0].written, "{}", result[0].message);
        assert!(!result[1].written);
        assert!(apply_batch(&mut session, "round", &[approve()]).is_err());
        let updated = record_by_id(root, &a.id).unwrap();
        assert_eq!(updated.body.unwrap().matches("追加一次").count(), 1);
        assert_eq!(record_by_id(root, &b.id).unwrap().revision, b.revision);
        session.pending_actions = vec![proposal(&a.id, "2026-03-03")];
        assert!(!apply_batch(&mut session, "round", &[approve()]).unwrap()[0].written);
        let undo = result[0].undo.clone().unwrap();
        let restored =
            records::undo_assistant(session.workspace_root.clone(), undo.clone()).unwrap();
        assert_eq!(restored.removed.len(), 1);
        assert_eq!(record_by_id(root, &a.id).unwrap().revision, a.revision);
        assert!(records::undo_assistant(session.workspace_root.clone(), undo).is_err());
        session.pending_actions = vec![proposal(&a.id, "2026-02-31")];
        let failed = apply_batch(&mut session, "round", &[approve()]).unwrap();
        assert!(!failed[0].written && failed[0].undo.is_none());
        assert_eq!(record_by_id(root, &a.id).unwrap().revision, a.revision);
        session.pending_actions = vec![proposal(&a.id, "2026-03-03")];
        let success = apply_batch(&mut session, "round", &[approve()]).unwrap();
        let fresh = record_by_id(root, &a.id).unwrap();
        records::update(
            root,
            fresh.path.as_deref().unwrap(),
            "litigation",
            fresh.fields,
            "后续编辑".into(),
            fresh.revision.as_deref(),
        )
        .unwrap();
        assert!(
            records::undo_assistant(session.workspace_root, success[0].undo.clone().unwrap())
                .is_err()
        );
        assert!(record_by_id(root, &a.id)
            .unwrap()
            .body
            .unwrap()
            .contains("后续编辑"));
    }
}
