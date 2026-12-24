use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::PathBuf;
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tauri::Manager;

mod decision;
pub use decision::*;

type AppResult<T> = Result<T, String>;

const KEYCHAIN_SERVICE: &str = "com.legalbiz.ai";

fn keychain_username(settings: &AiSettings) -> String {
    let url = settings.base_url.trim().trim_end_matches('/');
    if url.is_empty() || url == default_base_url(&settings.provider) {
        format!("provider-{}", settings.provider)
    } else {
        // 不同服务地址不能共享密钥。
        format!(
            "provider-{}-{:x}",
            settings.provider,
            Sha256::digest(url.as_bytes())
        )
    }
}

pub const DEFAULT_SYSTEM_PROMPT: &str = r#"你是法律业务管理系统的字段抽取助手。用户会给你一段中文文本（合同、邮件、起诉状、咨询记录、备忘等）。请按照下方"字段定义"，从原文中精确抽取每个字段的值。

规则：
1) 严格输出 JSON：键为字段 key，值为字符串。
2) 没有抽取到的字段，请直接省略不要包含；不要写空字符串、不要写"未提供"。
3) 日期统一为 YYYY-MM-DD（不补全为不准确的日期）。
4) 金额输出纯数字，不带千分位逗号、不带"元"。
5) 不要捏造任何数据；若不确定，请省略。
6) 只输出 JSON，不要 markdown 代码块包裹，不要任何解释或说明文字。"#;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AiSettings {
    #[serde(default)]
    pub provider: String,
    #[serde(skip)]
    pub session: String,
    #[serde(skip)]
    decision_key: bool,
    #[serde(default, skip_serializing)]
    pub api_key: String,
    #[serde(default)]
    pub base_url: String,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub temperature: Option<f32>,
    #[serde(default)]
    pub max_tokens: Option<u32>,
    #[serde(default)]
    pub system_prompt: String,
    #[serde(default)]
    pub timeout_seconds: Option<u32>,
    #[serde(default)]
    pub enabled: bool,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ToolDefinition {
    pub name: String,
    pub description: String,
    pub parameters: serde_json::Value,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ToolCall {
    pub id: String,
    pub name: String,
    pub arguments: serde_json::Value,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ToolResult {
    pub tool_call_id: String,
    pub content: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_calls: Option<Vec<ToolCall>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_call_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatResult {
    pub content: String,
    pub provider: String,
    pub model: String,
    pub latency_ms: u64,
}

fn ai_settings_path(app: &tauri::AppHandle) -> AppResult<PathBuf> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    Ok(dir.join("ai.json"))
}

fn credential(settings: &AiSettings) -> AppResult<keyring::Entry> {
    if !cfg!(any(target_os = "macos", target_os = "windows")) {
        return Err("当前系统未启用原生凭据库。".into());
    }
    keyring::Entry::new(
        if settings.decision_key {
            "com.legalbiz.decision"
        } else {
            KEYCHAIN_SERVICE
        },
        &keychain_username(settings),
    )
    .map_err(|e| format!("无法访问系统凭据库：{e}"))
}

fn stored_key(settings: &AiSettings) -> AppResult<Option<String>> {
    if settings.provider.is_empty() {
        return Ok(None);
    }
    match credential(settings)?.get_password() {
        Ok(key) => Ok(Some(key)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(format!("无法读取系统凭据：{e}")),
    }
}

fn put_key(settings: &AiSettings, migrating: bool) -> AppResult<()> {
    let key = settings.api_key.trim();
    if key.is_empty() {
        return Ok(());
    }
    if migrating {
        if let Some(saved) = stored_key(settings)? {
            if saved == key {
                return Ok(());
            }
            return Err("发现不同的历史密钥，已保留原配置，请核对后再迁移。".into());
        }
    }
    credential(settings)?
        .set_password(key)
        .map_err(|e| format!("系统凭据写入失败：{e}"))?;
    if stored_key(settings)?.as_deref() != Some(key) {
        return Err("系统凭据回读校验失败，未清理历史配置。".into());
    }
    Ok(())
}

fn disk_settings(app: &tauri::AppHandle) -> AppResult<Option<AiSettings>> {
    match fs::read(ai_settings_path(app)?) {
        Ok(raw) => serde_json::from_slice(&raw)
            .map(Some)
            .map_err(|e| format!("AI 配置无法解析，已保留原文件：{e}")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("无法读取 AI 配置：{e}")),
    }
}

fn save_public_settings(app: &tauri::AppHandle, mut settings: AiSettings) -> AppResult<AiSettings> {
    settings.api_key.clear();
    settings.enabled = stored_key(&settings)?.is_some();
    let path = ai_settings_path(app)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(crate::stringify)?;
    }
    crate::workspace::write_json(&path, &settings)?;
    Ok(settings)
}

#[tauri::command]
pub fn load_ai_settings(
    app: tauri::AppHandle,
    legacy: Option<AiSettings>,
) -> AppResult<AiSettings> {
    let disk = disk_settings(&app)?;
    if let Some(old) = &disk {
        put_key(old, true)?;
    }
    if let Some(old) = &legacy {
        put_key(old, true)?;
    }
    let migrating = legacy.is_some() || disk.as_ref().is_some_and(|s| !s.api_key.is_empty());
    let mut settings = disk.or(legacy).unwrap_or_default();
    if migrating {
        return save_public_settings(&app, settings);
    }
    settings.enabled = stored_key(&settings)?.is_some();
    Ok(settings)
}

/// 切换服务时只返回凭据是否存在，密钥始终由后端读取。
#[tauri::command]
pub fn ai_key_status(provider: String, base_url: String) -> AppResult<bool> {
    let settings = AiSettings {
        provider,
        base_url,
        ..Default::default()
    };
    Ok(stored_key(&settings)?.is_some())
}

#[tauri::command]
pub fn save_ai_settings(
    app: tauri::AppHandle,
    settings: AiSettings,
    clear_key: Option<bool>,
) -> AppResult<AiSettings> {
    if let Some(old) = disk_settings(&app)? {
        put_key(&old, true)?;
    }
    if clear_key == Some(true) {
        match credential(&settings)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => (),
            Err(e) => return Err(format!("无法删除系统凭据：{e}")),
        }
    } else {
        put_key(&settings, false)?;
    }
    save_public_settings(&app, settings)
}

pub(crate) fn request_settings(app: &tauri::AppHandle) -> AppResult<AiSettings> {
    let mut settings = disk_settings(app)?.ok_or("请先配置 AI 接口。")?;
    settings.api_key = stored_key(&settings)?.ok_or("请先在设置中保存 API Key。")?;
    Ok(settings)
}

fn resolve_request_key(app: &tauri::AppHandle, settings: &mut AiSettings) -> AppResult<()> {
    if settings.provider == "custom" && settings.base_url.trim().is_empty() {
        return Err("自定义服务必须填写接口地址。".into());
    }
    if settings.api_key.trim().is_empty() {
        let saved = request_settings(app)?;
        if keychain_username(settings) != keychain_username(&saved) {
            return Err("服务或地址已变更，请先配置该地址的密钥。".into());
        }
        settings.api_key = saved.api_key;
    }
    Ok(())
}

fn client() -> AppResult<&'static reqwest::Client> {
    static HTTP: OnceLock<AppResult<reqwest::Client>> = OnceLock::new();
    HTTP.get_or_init(|| {
        reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|e| format!("HTTP 客户端初始化失败：{e}"))
    })
    .as_ref()
    .map_err(Clone::clone)
}

#[tauri::command]
pub fn ai_default_system_prompt() -> &'static str {
    DEFAULT_SYSTEM_PROMPT
}

fn resolved_target(settings: &AiSettings) -> (String, String, String) {
    let provider = if settings.provider.is_empty() {
        "openai".to_string()
    } else {
        settings.provider.clone()
    };
    let base_url = if settings.base_url.trim().is_empty() {
        default_base_url(&provider).to_string()
    } else {
        settings.base_url.trim().trim_end_matches('/').to_string()
    };
    let model = if settings.model.trim().is_empty() {
        default_model(&provider).to_string()
    } else {
        let raw = settings.model.trim();
        if provider == "opencode-go" {
            raw.strip_prefix("opencode-go/").unwrap_or(raw).to_string()
        } else {
            raw.to_string()
        }
    };
    (provider, base_url, model)
}

pub(crate) fn target_for(settings: &AiSettings) -> serde_json::Value {
    serde_json::json!(resolved_target(settings))
}

pub(crate) fn automation_target(app: &tauri::AppHandle) -> AppResult<serde_json::Value> {
    let settings = disk_settings(app)?.ok_or("请先配置 AI 接口。")?;
    Ok(target_for(&settings))
}

#[tauri::command]
pub async fn ai_chat(
    app: tauri::AppHandle,
    mut settings: AiSettings,
    messages: Vec<ChatMessage>,
) -> AppResult<ChatResult> {
    resolve_request_key(&app, &mut settings)?;
    let (provider, base_url, model) = resolved_target(&settings);
    let api_key = settings.api_key.trim().to_string();
    if api_key.is_empty() {
        return Err("尚未配置 API Key（去设置 → AI 配置）".into());
    }

    let timeout = settings.timeout_seconds.unwrap_or(60).clamp(5, 600) as u64;
    let client = client()?;

    let started = Instant::now();
    let content = match provider.as_str() {
        "anthropic" | "claude" => {
            call_anthropic(
                client,
                timeout,
                &base_url,
                &api_key,
                &model,
                &messages,
                settings.temperature,
                settings.max_tokens,
            )
            .await?
        }
        _ => {
            call_openai_compatible(
                client,
                timeout,
                &base_url,
                &api_key,
                &model,
                &messages,
                settings.temperature,
                settings.max_tokens,
            )
            .await?
        }
    };
    let latency_ms = started.elapsed().as_millis() as u64;
    Ok(ChatResult {
        content,
        provider,
        model,
        latency_ms,
    })
}

#[tauri::command]
pub async fn ai_test(app: tauri::AppHandle, mut settings: AiSettings) -> AppResult<ChatResult> {
    if settings.api_key.trim().is_empty() {
        settings.api_key = stored_key(&settings)?.ok_or("请填写该服务的 API Key。")?;
    }
    let messages = vec![
        ChatMessage {
            role: "system".into(),
            content: "你是连通性测试助手，只能回复要求的内容。".into(),
            tool_calls: None,
            tool_call_id: None,
            name: None,
        },
        ChatMessage {
            role: "user".into(),
            content: "请只回复两个汉字：连通".into(),
            tool_calls: None,
            tool_call_id: None,
            name: None,
        },
    ];
    ai_chat(app, settings, messages).await
}

fn default_base_url(provider: &str) -> &'static str {
    match provider {
        "opencode-go" => "https://opencode.ai/inference/go/openai/v1",
        "opencode-decision" => "https://opencode.ai/inference/go/systemone/v1",
        "deepseek" => "https://api.deepseek.com/v1",
        "anthropic" | "claude" => "https://api.anthropic.com",
        "doubao" | "ark" | "volces" => "https://ark.cn-beijing.volces.com/api/v3",
        _ => "https://api.openai.com/v1",
    }
}

fn default_model(provider: &str) -> &'static str {
    match provider {
        "opencode-go" => "kimi-k3",
        "opencode-decision" => "jev-1.16",
        "deepseek" => "deepseek-flash",
        "anthropic" | "claude" => "claude-sonnet-4-5",
        "doubao" | "ark" | "volces" => "doubao-1-5-pro-32k-250115",
        _ => "gpt-4o-mini",
    }
}

fn chat_request(
    client: &reqwest::Client,
    base_url: &str,
    session: &str,
) -> reqwest::RequestBuilder {
    let request = client.post(format!("{base_url}/chat/completions"));
    if base_url != default_base_url("opencode-go") {
        return request;
    }
    let id = if session.is_empty() {
        crate::ai_agent::new_session_id()
    } else {
        session.to_owned()
    };
    request
        .header(
            "User-Agent",
            concat!("LegalBiz/", env!("CARGO_PKG_VERSION")),
        )
        .header("x-opencode-session", id)
}

async fn call_openai_compatible(
    client: &reqwest::Client,
    timeout: u64,
    base_url: &str,
    api_key: &str,
    model: &str,
    messages: &[ChatMessage],
    temperature: Option<f32>,
    max_tokens: Option<u32>,
) -> AppResult<String> {
    #[derive(Serialize)]
    struct Body<'a> {
        model: &'a str,
        messages: &'a [ChatMessage],
        #[serde(skip_serializing_if = "Option::is_none")]
        temperature: Option<f32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        max_tokens: Option<u32>,
        stream: bool,
    }
    let body = Body {
        model,
        messages,
        temperature,
        max_tokens,
        stream: false,
    };
    let resp = chat_request(client, base_url, "")
        .timeout(Duration::from_secs(timeout))
        .bearer_auth(api_key)
        .header("Content-Type", "application/json")
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("请求失败：{}", e))?;
    let status = resp.status();
    let text = resp
        .text()
        .await
        .map_err(|e| format!("响应读取失败：{}", e))?;
    if !status.is_success() {
        return Err(format!("HTTP {} - {}", status, truncate(&text, 600)));
    }
    let value: serde_json::Value = serde_json::from_str(&text).map_err(|e| {
        format!(
            "响应不是合法 JSON：{}\n原始响应：{}",
            e,
            truncate(&text, 400)
        )
    })?;
    if let Some(err) = value.get("error") {
        return Err(format!("接口错误：{}", err));
    }
    let content = value
        .pointer("/choices/0/message/content")
        .and_then(|s| s.as_str())
        .ok_or_else(|| {
            format!(
                "响应缺少 choices[0].message.content：{}",
                truncate(&text, 600)
            )
        })?;
    Ok(content.to_string())
}

async fn call_anthropic(
    client: &reqwest::Client,
    timeout: u64,
    base_url: &str,
    api_key: &str,
    model: &str,
    messages: &[ChatMessage],
    temperature: Option<f32>,
    max_tokens: Option<u32>,
) -> AppResult<String> {
    let mut system_text: Option<String> = None;
    let mut user_messages: Vec<serde_json::Value> = Vec::new();
    for m in messages {
        if m.role == "system" {
            system_text = Some(match system_text {
                Some(prev) => format!("{}\n\n{}", prev, m.content),
                None => m.content.clone(),
            });
        } else {
            user_messages.push(serde_json::json!({
                "role": m.role,
                "content": m.content,
            }));
        }
    }

    #[derive(Serialize)]
    struct Body<'a> {
        model: &'a str,
        max_tokens: u32,
        #[serde(skip_serializing_if = "Option::is_none")]
        system: Option<String>,
        messages: Vec<serde_json::Value>,
        #[serde(skip_serializing_if = "Option::is_none")]
        temperature: Option<f32>,
    }
    let body = Body {
        model,
        max_tokens: max_tokens.unwrap_or(2048),
        system: system_text,
        messages: user_messages,
        temperature,
    };
    let url = format!("{}/v1/messages", base_url.trim_end_matches('/'));
    let resp = client
        .post(&url)
        .timeout(Duration::from_secs(timeout))
        .header("x-api-key", api_key)
        .header("anthropic-version", "2023-06-01")
        .header("content-type", "application/json")
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("请求失败：{}", e))?;
    let status = resp.status();
    let text = resp
        .text()
        .await
        .map_err(|e| format!("响应读取失败：{}", e))?;
    if !status.is_success() {
        return Err(format!("HTTP {} - {}", status, truncate(&text, 600)));
    }
    let value: serde_json::Value = serde_json::from_str(&text).map_err(|e| {
        format!(
            "响应不是合法 JSON：{}\n原始响应：{}",
            e,
            truncate(&text, 400)
        )
    })?;
    if let Some(err) = value.get("error") {
        return Err(format!("接口错误：{}", err));
    }
    if let Some(arr) = value.get("content").and_then(|c| c.as_array()) {
        let mut out = String::new();
        for item in arr {
            if let Some(t) = item.get("text").and_then(|s| s.as_str()) {
                out.push_str(t);
            }
        }
        if !out.is_empty() {
            return Ok(out);
        }
    }
    if let Some(s) = value.get("content").and_then(|s| s.as_str()) {
        return Ok(s.to_string());
    }
    Err(format!("响应缺少 content[].text：{}", truncate(&text, 600)))
}

fn truncate(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    let mut s: String = text.chars().take(max).collect();
    s.push('…');
    s
}

// ---------------------------------------------------------------------------
// Agent Chat — Tool Calling + Structured Output
// ---------------------------------------------------------------------------

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct AgentChatResult {
    pub content: Option<String>,
    pub tool_calls: Vec<ToolCall>,
    pub provider: String,
    pub model: String,
    pub latency_ms: u64,
    pub finish_reason: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ResponseFormat {
    pub format_type: String,
    pub json_schema: Option<serde_json::Value>,
}

/// Chat with tools support. Accepts messages + tool definitions + optional tool_choice.
#[tauri::command]
pub async fn ai_agent_chat(
    app: tauri::AppHandle,
    mut settings: AiSettings,
    messages: Vec<ChatMessage>,
    tools: Vec<ToolDefinition>,
    tool_choice: Option<String>,
) -> AppResult<AgentChatResult> {
    resolve_request_key(&app, &mut settings)?;
    let conv_messages: Vec<serde_json::Value> = messages
        .iter()
        .map(|m| {
            let mut msg = serde_json::json!({
                "role": m.role,
                "content": m.content,
            });
            if let Some(ref tc) = m.tool_calls {
                // Serialize tool_calls in OpenAI format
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
            msg
        })
        .collect();

    call_llm_with_tools(settings, &conv_messages, &tools, tool_choice).await
}

/// Internal: dispatch to provider-specific tool-calling implementations.
pub(crate) async fn call_llm_with_tools(
    settings: AiSettings,
    messages: &[serde_json::Value],
    tools: &[ToolDefinition],
    tool_choice: Option<String>,
) -> AppResult<AgentChatResult> {
    let (provider, base_url, model) = resolved_target(&settings);
    let api_key = settings.api_key.trim().to_string();
    if api_key.is_empty() {
        return Err("尚未配置 API Key（去设置 → AI 配置）".into());
    }

    let timeout = settings.timeout_seconds.unwrap_or(120).clamp(5, 600) as u64;
    let client = client()?;

    let started = Instant::now();
    let result = match provider.as_str() {
        "anthropic" | "claude" => {
            call_anthropic_with_tools(
                client,
                timeout,
                &base_url,
                &api_key,
                &model,
                messages,
                tools,
                tool_choice,
                settings.temperature,
                settings.max_tokens,
            )
            .await?
        }
        _ => {
            call_openai_with_tools(
                client,
                &settings.session,
                timeout,
                &base_url,
                &api_key,
                &model,
                messages,
                tools,
                tool_choice,
                settings.temperature,
                settings.max_tokens,
            )
            .await?
        }
    };
    let latency_ms = started.elapsed().as_millis() as u64;
    Ok(AgentChatResult {
        content: result.content,
        tool_calls: result.tool_calls,
        provider,
        model,
        latency_ms,
        finish_reason: result.finish_reason,
    })
}

// 当前工具会话只保存可见回答与工具结果。官方 DeepSeek 使用非思考模式，
// 以免下一轮要求回传未保存的 reasoning_content。自定义网关保持原请求格式。
fn tool_options(base_url: &str, body: &mut serde_json::Value) {
    if matches!(
        base_url,
        "https://api.deepseek.com" | "https://api.deepseek.com/v1"
    ) {
        body["thinking"] = serde_json::json!({"type": "disabled"});
    }
}

/// OpenAI-compatible chat with tools support.
async fn call_openai_with_tools(
    client: &reqwest::Client,
    session: &str,
    timeout: u64,
    base_url: &str,
    api_key: &str,
    model: &str,
    messages: &[serde_json::Value],
    tools: &[ToolDefinition],
    tool_choice: Option<String>,
    temperature: Option<f32>,
    max_tokens: Option<u32>,
) -> AppResult<AgentChatResult> {
    let openai_tools: Vec<serde_json::Value> = tools
        .iter()
        .map(|t| {
            serde_json::json!({
                "type": "function",
                "function": {
                    "name": t.name,
                    "description": t.description,
                    "parameters": t.parameters,
                }
            })
        })
        .collect();

    let mut body = serde_json::json!({
        "model": model,
        "messages": messages,
        "stream": false,
    });

    if let Some(temp) = temperature {
        body["temperature"] = serde_json::json!(temp);
    }
    if let Some(mt) = max_tokens {
        body["max_tokens"] = serde_json::json!(mt);
    }
    if !tools.is_empty() {
        body["tools"] = serde_json::json!(openai_tools);
        tool_options(base_url, &mut body);
    }
    match tool_choice.as_deref() {
        Some("none") => {
            body["tool_choice"] = serde_json::json!("none");
        }
        Some("required") => {
            body["tool_choice"] = serde_json::json!("required");
        }
        Some("auto") | None if !tools.is_empty() => {
            body["tool_choice"] = serde_json::json!("auto");
        }
        Some(name) => {
            body["tool_choice"] = serde_json::json!({
                "type": "function",
                "function": {"name": name}
            });
        }
        _ => {}
    }

    let resp = chat_request(client, base_url, session)
        .timeout(Duration::from_secs(timeout))
        .bearer_auth(api_key)
        .header("Content-Type", "application/json")
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("请求失败：{}", e))?;
    let status = resp.status();
    let text = resp
        .text()
        .await
        .map_err(|e| format!("响应读取失败：{}", e))?;
    if !status.is_success() {
        return Err(format!("HTTP {} - {}", status, truncate(&text, 600)));
    }
    let value: serde_json::Value = serde_json::from_str(&text).map_err(|e| {
        format!(
            "响应不是合法 JSON：{}\n原始响应：{}",
            e,
            truncate(&text, 400)
        )
    })?;
    if let Some(err) = value.get("error") {
        return Err(format!("接口错误：{}", err));
    }

    let choice = value
        .pointer("/choices/0")
        .ok_or_else(|| format!("响应缺少 choices[0]：{}", truncate(&text, 600)))?;
    let message = choice
        .get("message")
        .ok_or_else(|| format!("响应缺少 choices[0].message：{}", truncate(&text, 600)))?;
    let finish_reason = choice["finish_reason"]
        .as_str()
        .unwrap_or("stop")
        .to_string();

    let content = message["content"].as_str().map(String::from);

    let mut tool_calls = Vec::new();
    if let Some(tc_array) = message["tool_calls"].as_array() {
        for tc in tc_array {
            let args_str = tc["function"]["arguments"].as_str().unwrap_or("{}");
            let arguments: serde_json::Value =
                serde_json::from_str(args_str).unwrap_or(serde_json::Value::Null);
            tool_calls.push(ToolCall {
                id: tc["id"].as_str().unwrap_or("").to_string(),
                name: tc["function"]["name"].as_str().unwrap_or("").to_string(),
                arguments,
            });
        }
    }

    Ok(AgentChatResult {
        content,
        tool_calls,
        provider: String::new(),
        model: model.to_string(),
        latency_ms: 0,
        finish_reason,
    })
}

/// Anthropic messages API with tools support.
async fn call_anthropic_with_tools(
    client: &reqwest::Client,
    timeout: u64,
    base_url: &str,
    api_key: &str,
    model: &str,
    messages: &[serde_json::Value],
    tools: &[ToolDefinition],
    tool_choice: Option<String>,
    temperature: Option<f32>,
    max_tokens: Option<u32>,
) -> AppResult<AgentChatResult> {
    // Separate system messages from conversation
    let mut system_text: Option<String> = None;
    let mut anthropic_messages: Vec<serde_json::Value> = Vec::new();
    for m in messages {
        let role = m["role"].as_str().unwrap_or("user");
        if role == "system" {
            let content = m["content"].as_str().unwrap_or("");
            system_text = Some(match system_text {
                Some(prev) => format!("{}\n\n{}", prev, content),
                None => content.to_string(),
            });
        } else if role == "tool" {
            // Anthropic expects tool results as user messages with tool_result content blocks
            let tool_call_id = m["tool_call_id"].as_str().unwrap_or("");
            let content = m["content"].as_str().unwrap_or("");
            anthropic_messages.push(serde_json::json!({
                "role": "user",
                "content": [{
                    "type": "tool_result",
                    "tool_use_id": tool_call_id,
                    "content": content,
                }]
            }));
        } else {
            // Check if this is an assistant message with tool_calls
            if role == "assistant" {
                if let Some(tc_array) = m["tool_calls"].as_array() {
                    let mut content_blocks: Vec<serde_json::Value> = Vec::new();
                    // Add text content if present
                    if let Some(text) = m["content"].as_str() {
                        if !text.is_empty() {
                            content_blocks.push(serde_json::json!({
                                "type": "text",
                                "text": text
                            }));
                        }
                    }
                    for tc in tc_array {
                        let args: serde_json::Value =
                            if let Some(s) = tc["function"]["arguments"].as_str() {
                                serde_json::from_str(s).unwrap_or(serde_json::Value::Null)
                            } else {
                                tc["function"]["arguments"].clone()
                            };
                        content_blocks.push(serde_json::json!({
                            "type": "tool_use",
                            "id": tc["id"].as_str().unwrap_or(""),
                            "name": tc["function"]["name"].as_str().unwrap_or(""),
                            "input": args,
                        }));
                    }
                    if !content_blocks.is_empty() {
                        anthropic_messages.push(serde_json::json!({
                            "role": "assistant",
                            "content": content_blocks,
                        }));
                    }
                    continue;
                }
            }
            // Default: plain text message
            let content = m["content"].as_str().unwrap_or("");
            // Skip empty messages
            if content.is_empty() && role != "assistant" {
                continue;
            }
            anthropic_messages.push(serde_json::json!({
                "role": role,
                "content": content,
            }));
        }
    }

    let anthropic_tools: Vec<serde_json::Value> = tools
        .iter()
        .map(|t| {
            serde_json::json!({
                "name": t.name,
                "description": t.description,
                "input_schema": t.parameters,
            })
        })
        .collect();

    let mut body = serde_json::json!({
        "model": model,
        "max_tokens": max_tokens.unwrap_or(4096),
        "messages": anthropic_messages,
    });

    if let Some(sys) = system_text {
        body["system"] = serde_json::json!(sys);
    }
    if let Some(temp) = temperature {
        body["temperature"] = serde_json::json!(temp);
    }
    if !tools.is_empty() {
        body["tools"] = serde_json::json!(anthropic_tools);
    }
    match tool_choice.as_deref() {
        Some("auto") | None if !tools.is_empty() => {
            body["tool_choice"] = serde_json::json!({"type": "auto"});
        }
        Some("any") | Some("required") => {
            body["tool_choice"] = serde_json::json!({"type": "any"});
        }
        Some(name) => {
            body["tool_choice"] = serde_json::json!({"type": "tool", "name": name});
        }
        _ => {}
    }

    let url = format!("{}/v1/messages", base_url.trim_end_matches('/'));
    let resp = client
        .post(&url)
        .timeout(Duration::from_secs(timeout))
        .header("x-api-key", api_key)
        .header("anthropic-version", "2023-06-01")
        .header("content-type", "application/json")
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("请求失败：{}", e))?;
    let status = resp.status();
    let text = resp
        .text()
        .await
        .map_err(|e| format!("响应读取失败：{}", e))?;
    if !status.is_success() {
        return Err(format!("HTTP {} - {}", status, truncate(&text, 600)));
    }
    let value: serde_json::Value = serde_json::from_str(&text).map_err(|e| {
        format!(
            "响应不是合法 JSON：{}\n原始响应：{}",
            e,
            truncate(&text, 400)
        )
    })?;
    if let Some(err) = value.get("error") {
        return Err(format!("接口错误：{}", err));
    }

    let stop_reason = value["stop_reason"].as_str().unwrap_or("end_turn");
    let finish_reason = match stop_reason {
        "tool_use" => "tool_calls",
        "end_turn" => "stop",
        "max_tokens" => "length",
        _ => "stop",
    };

    let mut content_text = String::new();
    let mut tool_calls = Vec::new();

    if let Some(content_blocks) = value["content"].as_array() {
        for block in content_blocks {
            match block["type"].as_str().unwrap_or("") {
                "text" => {
                    if let Some(t) = block["text"].as_str() {
                        content_text.push_str(t);
                    }
                }
                "tool_use" => {
                    tool_calls.push(ToolCall {
                        id: block["id"].as_str().unwrap_or("").to_string(),
                        name: block["name"].as_str().unwrap_or("").to_string(),
                        arguments: block["input"].clone(),
                    });
                }
                _ => {}
            }
        }
    }

    Ok(AgentChatResult {
        content: if content_text.is_empty() {
            None
        } else {
            Some(content_text)
        },
        tool_calls,
        provider: String::new(),
        model: model.to_string(),
        latency_ms: 0,
        finish_reason: finish_reason.to_string(),
    })
}

// TODO: Streaming support — add ai_chat_stream command using SSE events.
// For now, all requests use stream: false and return complete responses.

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deepseek_preset_uses_one_target_and_scopes_tool_options() {
        let mut settings = AiSettings {
            provider: "deepseek".into(),
            ..Default::default()
        };
        let (_, url, model) = resolved_target(&settings);
        assert_eq!(model, "deepseek-flash");
        let mut body = serde_json::json!({});
        tool_options(&url, &mut body);
        assert_eq!(body["thinking"]["type"], "disabled");
        settings.base_url = "https://gateway.example/v1/".into();
        settings.model = "my-model".into();
        let (_, url, model) = resolved_target(&settings);
        assert_eq!(model, "my-model");
        let mut other = serde_json::json!({});
        tool_options(&url, &mut other);
        assert!(other.get("thinking").is_none());
    }

    #[test]
    fn credentials_never_serialize_and_are_scoped_to_the_service() {
        let mut settings = AiSettings {
            provider: "deepseek".into(),
            api_key: "synthetic-key".into(),
            ..Default::default()
        };
        let json = serde_json::to_string(&settings).unwrap();
        assert!(!json.contains("synthetic-key") && !json.contains("apiKey"));
        let default = keychain_username(&settings);
        settings.base_url = "https://api.deepseek.com/v1/".into();
        assert_eq!(default, keychain_username(&settings));
        settings.base_url = "https://other.example.invalid/v1".into();
        assert_ne!(default, keychain_username(&settings));
        let legacy: AiSettings = serde_json::from_str(r#"{"apiKey":"synthetic-key"}"#).unwrap();
        assert_eq!(legacy.api_key, "synthetic-key");
        assert!(std::ptr::eq(client().unwrap(), client().unwrap()));
    }
}
