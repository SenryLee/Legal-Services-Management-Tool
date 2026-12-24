use super::*;

pub(super) fn classify_case_filename(
    path: &str,
    text: &str,
    deep_analyzed: bool,
) -> CaseAnalysisReport {
    let lower = format!("{} {}", path, text).to_lowercase();
    let name = Path::new(path)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(path)
        .to_string();
    let ext = Path::new(path)
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or("")
        .to_lowercase();
    let (document_type, directory, tags) =
        if contains_any(&lower, &["判决", "裁定", "调解书", "裁判"]) {
            ("裁判文书", "03案件材料/裁判文书", vec!["裁判文书"])
        } else if contains_any(&lower, &["开庭", "传票", "举证通知", "应诉通知", "通知书"])
        {
            ("法院通知", "03案件材料/法院通知", vec!["法院通知"])
        } else if contains_any(&lower, &["起诉状", "起诉书", "立案"]) {
            ("起诉材料", "03案件材料/起诉材料", vec!["起诉材料"])
        } else if contains_any(&lower, &["答辩", "反诉"]) {
            ("答辩材料", "03案件材料/答辩材料", vec!["答辩材料"])
        } else if contains_any(&lower, &["证据", "举证", "目录"]) {
            ("证据材料", "03案件材料/证据材料", vec!["证据"])
        } else if contains_any(&lower, &["代理意见", "代理词"]) {
            ("代理意见", "04工作产出/代理意见", vec!["工作产出"])
        } else if contains_any(&lower, &["庭审提纲", "发问提纲", "质证意见"]) {
            ("庭审材料", "04工作产出/庭审提纲", vec!["庭审"])
        } else if contains_any(&lower, &["聊天", "微信", "邮件", "沟通", "纪要"]) {
            ("沟通记录", "05沟通记录/客户沟通", vec!["沟通"])
        } else {
            ("待人工确认材料", "03案件材料/待人工确认", vec!["待确认"])
        };
    let stage = if contains_any(&lower, &["二审", "终审", "民终"]) {
        "二审"
    } else if contains_any(&lower, &["执行", "执恢", "执异"]) {
        "执行"
    } else if contains_any(&lower, &["再审"]) {
        "再审"
    } else if contains_any(&lower, &["仲裁"]) {
        "仲裁"
    } else if contains_any(&lower, &["保全"]) {
        "保全"
    } else if contains_any(&lower, &["调解"]) {
        "调解"
    } else {
        "一审"
    };
    let date = extract_date_like(text).unwrap_or_else(|| Local::now().date_naive().to_string());
    let mut todos = Vec::new();
    let mut deadlines = Vec::new();
    let mut index_updates = Vec::new();
    if document_type == "裁判文书" {
        todos.push("评估是否上诉/申请再审，并核算相应期限。".into());
        index_updates.push(CaseIndexUpdate {
            field_key: "status".into(),
            label: "案件状态".into(),
            value: "已判决/裁决（待人工确认）".into(),
        });
    }
    if document_type == "法院通知" {
        todos.push("核对通知载明的开庭、举证或提交材料期限。".into());
        if let Some(deadline) = extract_date_like(text) {
            deadlines.push(CaseDeadlineSuggestion {
                title: "根据法院通知核对关键期限".into(),
                date: deadline,
                basis: "从文件名或可读正文中识别到日期。".into(),
            });
        }
    }
    CaseAnalysisReport {
        file_path: path.into(),
        current_name: name,
        document_type: document_type.into(),
        stage: stage.into(),
        suggested_directory: directory.into(),
        suggested_filename: format!("{}-{}-{}.{}", date, stage, document_type, ext)
            .trim_end_matches('.')
            .to_string(),
        suggested_tags: tags.into_iter().map(String::from).collect(),
        suggested_index_updates: index_updates,
        suggested_todos: todos,
        suggested_deadlines: deadlines,
        wrong_case_suspected: contains_any(&lower, &["另案", "其他案件", "非本案", "错放"]),
        reasoning_excerpt: format!(
            "依据文件名/路径「{}」{}判断为{}，建议放入{}。",
            path,
            if deep_analyzed { "及可读正文" } else { "" },
            document_type,
            directory
        ),
        deep_analyzed,
    }
}

pub(super) fn append_actions_for_report(
    actions: &mut Vec<CaseAction>,
    report: &CaseAnalysisReport,
) {
    let target_dir = sanitize_relative_case_path(&report.suggested_directory);
    let target_path = format!(
        "{}/{}",
        target_dir,
        sanitize_path_segment(&report.suggested_filename)
    );
    let base_id = &report.file_path;
    actions.push(CaseAction {
        id: format!("mkdir-{}", base_id),
        kind: "create_directory".into(),
        title: format!("创建目录：{}", target_dir),
        description: "在固定一级目录下创建 AI 建议的二级目录。".into(),
        source_path: None,
        target_path: Some(target_dir),
        content: None,
    });
    actions.push(CaseAction {
        id: format!("move-{}", base_id),
        kind: "move_file".into(),
        title: format!("移动并命名：{}", report.current_name),
        description: format!("移动到 `{}`。", target_path),
        source_path: Some(report.file_path.clone()),
        target_path: Some(target_path),
        content: None,
    });
    if !report.suggested_index_updates.is_empty() || report.wrong_case_suspected {
        actions.push(CaseAction {
            id: format!("index-{}", base_id),
            kind: "update_index".into(),
            title: "更新案件总表建议摘要".into(),
            description: "只追加 AI 建议摘要，不直接覆盖已有 frontmatter。".into(),
            source_path: None,
            target_path: Some("index.md".into()),
            content: Some(index_update_content(report)),
        });
    }
    if !report.suggested_todos.is_empty() {
        actions.push(CaseAction {
            id: format!("todo-{}", base_id),
            kind: "update_todo".into(),
            title: "写入当前待办".into(),
            description: "把识别出的待办追加到 06待办与期限/当前待办.md。".into(),
            source_path: None,
            target_path: Some("06待办与期限/当前待办.md".into()),
            content: Some(report.suggested_todos.join("\n")),
        });
    }
    if !report.suggested_deadlines.is_empty() {
        actions.push(CaseAction {
            id: format!("deadline-{}", base_id),
            kind: "update_deadline".into(),
            title: "写入期限清单".into(),
            description: "把识别出的期限追加到 06待办与期限/期限清单.md。".into(),
            source_path: None,
            target_path: Some("06待办与期限/期限清单.md".into()),
            content: Some(
                report
                    .suggested_deadlines
                    .iter()
                    .map(|item| format!("{}：{}（{}）", item.date, item.title, item.basis))
                    .collect::<Vec<_>>()
                    .join("\n"),
            ),
        });
    }
    actions.push(CaseAction {
        id: format!("summary-{}", base_id),
        kind: "write_ai_summary".into(),
        title: "写入 AI 整理建议摘要".into(),
        description: "把本次识别依据写入 06待办与期限/AI整理建议.md。".into(),
        source_path: None,
        target_path: Some("06待办与期限/AI整理建议.md".into()),
        content: Some(format!(
            "- `{}`：{}{}",
            report.file_path,
            report.reasoning_excerpt,
            if report.wrong_case_suspected {
                "（疑似放错案件，禁止自动跨案件移动）"
            } else {
                ""
            }
        )),
    });
}
