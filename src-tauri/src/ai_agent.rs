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
        "move_file" | "agent_move_file" | "update_record_field" | "agent_update_record_field"
    )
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
            conv_messages.push(build_assistant_tool_message(&[tc.clone()], None));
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

        // Check finish reason
        match result.finish_reason.as_str() {
            "stop" => {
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
            "length" => {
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
            _ => {}
        }

        if result.tool_calls.is_empty() {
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

        // Check for dangerous tools requiring confirmation
        let policy = crate::workspace::read_or_create_config(Path::new(&workspace_root))?.ai_policy;
        let has_dangerous = result.tool_calls.iter().any(|tc| {
            if is_dangerous_tool(&tc.name) {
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
