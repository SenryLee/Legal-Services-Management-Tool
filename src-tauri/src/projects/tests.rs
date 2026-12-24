use crate::*;
use serde_json::json;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

/// 工作区外的临时文件夹，测试结束自动清理。
struct ExtDir(PathBuf);

impl ExtDir {
    fn new(label: &str) -> Self {
        let dir = std::env::temp_dir().join(format!(
            "legalbiz-项目测试-{}-{}-{}",
            label,
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }
}

impl Drop for ExtDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn add(root: &Path, dir: &Path, module: &str) -> projects::AddProjectResult {
    projects::add_project_folder(
        root.to_string_lossy().into(),
        dir.to_string_lossy().into(),
        module.into(),
        None,
    )
    .unwrap()
}

fn snapshot_record(root: &Path, key: &str) -> Option<RecordSummary> {
    load_snapshot(root)
        .unwrap()
        .records
        .into_iter()
        .find(|record| record.path.as_deref() == Some(key))
}

fn assert_consistent(root: &Path) {
    let cached = record_index::with_index(root, |idx| Ok(idx.snapshot())).unwrap();
    let actual = load_snapshot(root).unwrap();
    assert_eq!(
        serde_json::to_value(cached).unwrap(),
        serde_json::to_value(actual).unwrap()
    );
}

#[test]
fn skills_seed_toggle_and_prompt_composition() {
    let vault = crate::records::tests::Vault::new();
    let root = &vault.0;
    let ws: String = root.to_string_lossy().into();
    let skills = skills::list_skills(ws.clone()).unwrap();
    assert_eq!(skills.len(), 36);
    assert!(skills.iter().any(|skill| skill.id == "微信聊天分析"));
    assert!(skills.iter().all(|skill| skill.builtin));
    assert_eq!(skills.iter().filter(|skill| skill.enabled).count(), 5);
    let id = "dp-calc".to_string();
    let selected = vec![id.clone()];
    assert!(!skills::compose_system_prompt(root, None, &selected)
        .unwrap()
        .contains("技能：dp-calc"));
    skills::toggle_skill(ws.clone(), id.clone(), true).unwrap();
    let body = skills::read_skill(ws.clone(), id.clone()).unwrap();
    assert!(body.chars().count() > 4000);
    assert!(skills::compose_system_prompt(root, None, &selected)
        .unwrap()
        .contains(body.trim()));
    assert!(root
        .join(".legalbiz/skills/lit-master/references/common-rules.md")
        .is_file());
    skills::delete_skill(ws.clone(), id.clone()).unwrap();
    assert!(!skills::list_skills(ws.clone())
        .unwrap()
        .iter()
        .any(|s| s.id == id));

    skills::toggle_skill(ws.clone(), "更新台账".into(), false).unwrap();
    let skills = skills::list_skills(ws.clone()).unwrap();
    assert!(
        !skills
            .iter()
            .find(|skill| skill.id == "更新台账")
            .unwrap()
            .enabled
    );

    skills::save_skill(
        ws.clone(),
        None,
        "庭后复盘".into(),
        "# 庭后复盘\n\n复盘庭审要点。".into(),
    )
    .unwrap();
    let selected = vec!["庭后复盘".to_string(), "更新台账".to_string()];
    let prompt = skills::compose_system_prompt(root, None, &selected).unwrap();
    assert!(prompt.contains("庭后复盘"));
    assert!(!prompt.contains("更新台账"));

    let created = records::create(
        root,
        "litigation",
        json!({"title":"提示项目"}).as_object().unwrap().clone(),
        String::new(),
    )
    .unwrap();
    let key = created.upserted[0].path.clone().unwrap();
    let prompt = skills::compose_system_prompt(root, Some(&key), &[]).unwrap();
    assert!(prompt.contains("提示项目"));
    assert!(!prompt.contains("庭后复盘"));

    skills::delete_skill(ws.clone(), "案情摘要".into()).unwrap();
    let skills = skills::list_skills(ws).unwrap();
    assert!(!skills.iter().any(|skill| skill.id == "案情摘要"));
}

#[test]
fn external_project_stays_in_place_and_supports_updates() {
    let vault = crate::records::tests::Vault::new();
    let root = &vault.0;
    let ext = ExtDir::new("外部项目");
    fs::write(ext.0.join("起诉状草稿.md"), "客户发来的材料").unwrap();

    let result = add(root, &ext.0, "litigation");
    assert_eq!(result.items.len(), 1);
    assert_eq!(result.items[0].outcome, "created");
    assert_eq!(result.items[0].path, "@p1/index.md");
    assert!(result.items[0].linked);
    // 文件留在原地，原有内容不被改动。
    assert_eq!(
        fs::read_to_string(ext.0.join("起诉状草稿.md")).unwrap(),
        "客户发来的材料"
    );

    let record = snapshot_record(root, "@p1/index.md").unwrap();
    let mut fields = record.fields.clone();
    fields.insert("hearing_date".into(), "2026-12-20".into());
    let changes = records::update(
        root,
        "@p1/index.md",
        "litigation",
        fields,
        "办案记录".into(),
        record.revision.as_deref(),
    )
    .unwrap();
    // 项目本身 + 自动生成的开庭日程（日程在工作区日历里）。
    assert_eq!(changes.upserted.len(), 2);
    assert!(changes.upserted[1]
        .path
        .as_deref()
        .unwrap()
        .starts_with("calendar/2026/"));
    assert_consistent(root);
    let fresh = workspace::record_by_id(root, &record.id).unwrap();
    assert_eq!(fresh.fields["hearing_date"], "2026-12-20");
}

#[test]
fn unlink_keeps_files_and_retires_calendar_events() {
    let vault = crate::records::tests::Vault::new();
    let root = &vault.0;
    let ext = ExtDir::new("解除链接");
    fs::write(ext.0.join("证据清单.txt"), "原件").unwrap();
    add(root, &ext.0, "litigation");
    let record = snapshot_record(root, "@p1/index.md").unwrap();
    let mut fields = record.fields.clone();
    fields.insert("hearing_date".into(), "2026-12-20".into());
    let changes = records::update(
        root,
        "@p1/index.md",
        "litigation",
        fields,
        String::new(),
        record.revision.as_deref(),
    )
    .unwrap();
    let matter_id = changes.upserted[0].id.clone();
    let event_id = changes.upserted[1].id.clone();
    let latest = changes.upserted[0].clone();

    let removed = records::delete(root, "@p1/index.md", latest.revision.as_deref()).unwrap();
    assert!(removed.removed.contains(&matter_id));
    assert!(removed.removed.contains(&event_id));
    assert!(removed.trash_id.is_none());
    // 文件夹与档案都留在原地。
    assert!(ext.0.join("index.md").is_file());
    assert_eq!(
        fs::read_to_string(ext.0.join("证据清单.txt")).unwrap(),
        "原件"
    );
    assert!(snapshot_record(root, "@p1/index.md").is_none());
    assert!(projects::load(root).unwrap().links.is_empty());
    assert_consistent(root);
}

#[test]
fn readding_ready_folder_registers_without_rewrite() {
    let vault = crate::records::tests::Vault::new();
    let root = &vault.0;
    let ext = ExtDir::new("重新登记");
    add(root, &ext.0, "litigation");
    let record = snapshot_record(root, "@p1/index.md").unwrap();
    records::delete(root, "@p1/index.md", record.revision.as_deref()).unwrap();
    let before = fs::read_to_string(ext.0.join("index.md")).unwrap();

    let result = add(root, &ext.0, "litigation");
    assert_eq!(result.items[0].outcome, "ready");
    assert_eq!(result.items[0].path, "@p2/index.md");
    // 重新登记不重写档案文件。
    assert_eq!(fs::read_to_string(ext.0.join("index.md")).unwrap(), before);
    assert!(snapshot_record(root, "@p2/index.md").is_some());
    assert_consistent(root);
}

#[test]
fn create_project_folder_builds_skeleton_and_undo_removes_it() {
    let vault = crate::records::tests::Vault::new();
    let root = &vault.0;
    let result = projects::create_project_folder(
        root.to_string_lossy().into(),
        root.join("matters").join("诉讼").to_string_lossy().into(),
        "蓝澜花园施工纠纷".into(),
        "litigation".into(),
    )
    .unwrap();
    assert_eq!(result.items[0].outcome, "created");
    assert_eq!(
        result.items[0].path,
        "matters/诉讼/蓝澜花园施工纠纷/index.md"
    );
    let folder = root.join("matters/诉讼/蓝澜花园施工纠纷");
    assert!(folder.join("01案件总表").is_dir());
    assert!(folder.join("notes").is_dir());
    assert!(snapshot_record(root, "matters/诉讼/蓝澜花园施工纠纷/index.md").is_some());
    assert_consistent(root);

    let token = result.items[0].undo_token.clone().unwrap();
    projects::undo_project_action(root.to_string_lossy().into(), token.clone()).unwrap();
    assert!(!folder.exists());
    assert!(snapshot_record(root, "matters/诉讼/蓝澜花园施工纠纷/index.md").is_none());
    assert_consistent(root);
    // 撤销凭证一次性。
    assert!(projects::undo_project_action(root.to_string_lossy().into(), token).is_err());
}

#[test]
fn adopt_preserves_body_and_undo_restores_exact_bytes() {
    let vault = crate::records::tests::Vault::new();
    let root = &vault.0;
    let ext = ExtDir::new("收养档案");
    let original = "立项材料清单\n\n- 起诉状初稿\n- 证据目录\n";
    fs::write(ext.0.join("index.md"), original).unwrap();

    let result = add(root, &ext.0, "non_litigation");
    assert_eq!(result.items[0].outcome, "adopted");
    // 快照记录不带正文，正文用详情接口读。
    let detail = workspace::read_record(root, "@p1/index.md").unwrap();
    // 原文件内容全部进入正文。
    assert!(detail.body.as_deref().unwrap().contains("起诉状初稿"));
    assert!(detail.id.starts_with("NON-"));
    let expected_title = ext.0.file_name().unwrap().to_string_lossy().to_string();
    assert_eq!(detail.fields["title"], expected_title);
    assert_consistent(root);

    let token = result.items[0].undo_token.clone().unwrap();
    projects::undo_project_action(root.to_string_lossy().into(), token).unwrap();
    assert_eq!(
        fs::read_to_string(ext.0.join("index.md")).unwrap(),
        original
    );
    assert!(snapshot_record(root, "@p1/index.md").is_none());
    assert!(projects::load(root).unwrap().links.is_empty());
}

#[test]
fn registration_guards_reject_unsuitable_targets() {
    let vault = crate::records::tests::Vault::new();
    let root = &vault.0;
    let ext = ExtDir::new("守卫");
    let ws: String = root.to_string_lossy().into();
    let try_add = |dir: &Path, module: &str| {
        projects::add_project_folder(
            ws.clone(),
            dir.to_string_lossy().into(),
            module.into(),
            None,
        )
    };
    assert!(try_add(root, "litigation")
        .unwrap_err()
        .contains("工作区本身"));
    assert!(try_add(&root.join("matters"), "litigation")
        .unwrap_err()
        .contains("业务目录"));
    fs::create_dir_all(root.join("matters/诉讼")).unwrap();
    assert!(try_add(&root.join("matters/诉讼"), "litigation")
        .unwrap_err()
        .contains("分类文件夹"));
    // 标准位置的项目已在台账里，重复添加直接返回“已存在”。
    let created = records::create(
        root,
        "litigation",
        json!({"title":"标准案件"}).as_object().unwrap().clone(),
        String::new(),
    )
    .unwrap();
    let case_dir = root
        .join(created.upserted[0].path.as_deref().unwrap())
        .parent()
        .unwrap()
        .to_path_buf();
    let existing = try_add(&case_dir, "litigation").unwrap();
    assert_eq!(existing.items[0].outcome, "exists");
    assert!(!existing.items[0].linked);
    assert!(try_add(Path::new("/肯定不存在的地方"), "litigation")
        .unwrap_err()
        .contains("不存在"));
    assert!(try_add(&ext.0, "client")
        .unwrap_err()
        .contains("诉讼或非诉"));
    // 越权路径键一律拒绝。
    assert!(workspace::safe_join_relative(root, "@/etc/passwd").is_err());
    assert!(workspace::safe_join_relative(root, "@p1/../x").is_err());
    assert!(workspace::safe_join_relative(root, "@p99/index.md").is_err());
    assert!(workspace::safe_join_relative(root, "/etc/passwd").is_err());
}

#[test]
fn moved_link_reports_diagnostic_and_relocate_restores() {
    let vault = crate::records::tests::Vault::new();
    let root = &vault.0;
    let ext = ExtDir::new("搬家");
    add(root, &ext.0, "litigation");
    let moved = ext.0.with_file_name(format!(
        "{}-新位置",
        ext.0.file_name().unwrap().to_string_lossy()
    ));
    fs::rename(&ext.0, &moved).unwrap();
    let snapshot = load_snapshot(root).unwrap();
    assert!(snapshot
        .diagnostics
        .iter()
        .any(|d| d.message.contains("已移走")));
    assert!(snapshot
        .records
        .iter()
        .all(|r| r.path.as_deref() != Some("@p1/index.md")));

    projects::relocate_project_link(
        root.to_string_lossy().into(),
        "p1".into(),
        moved.to_string_lossy().into(),
    )
    .unwrap();
    let snapshot = load_snapshot(root).unwrap();
    assert!(snapshot
        .records
        .iter()
        .any(|r| r.path.as_deref() == Some("@p1/index.md")));
    assert!(snapshot.diagnostics.is_empty());
    assert_consistent(root);
    fs::remove_dir_all(&moved).unwrap();
}

#[test]
fn in_workspace_folder_uses_link_key_and_stays_quiet() {
    let vault = crate::records::tests::Vault::new();
    let root = &vault.0;
    let dir = root.join("专项顾问工作");
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("背景资料.md"), "说明").unwrap();
    add(root, &dir, "non_litigation");
    // 登记文件夹里的记录用链接键，不按普通相对路径计。
    let record = snapshot_record(root, "@p1/index.md").unwrap();
    assert!(snapshot_record(root, "专项顾问工作/index.md").is_none());
    // 不提示“不在标准位置”。
    let snapshot = load_snapshot(root).unwrap();
    assert!(snapshot.diagnostics.is_empty());
    // 解除链接后文件原样保留，也不再提示。
    records::delete(root, "@p1/index.md", record.revision.as_deref()).unwrap();
    assert!(dir.join("index.md").is_file());
    assert_eq!(fs::read_to_string(dir.join("背景资料.md")).unwrap(), "说明");
    let snapshot = load_snapshot(root).unwrap();
    assert!(snapshot.diagnostics.is_empty());
    assert_consistent(root);
}

#[test]
fn auto_ensure_creates_undoes_and_respects_toggle() {
    let vault = crate::records::tests::Vault::new();
    let root = &vault.0;
    let ws: String = root.to_string_lossy().into();
    // 标准分类文件夹下的裸文件夹 + watch_dirs 指定的自定义分类文件夹。
    for dir in [
        "matters/诉讼/甲合同纠纷",
        "matters/诉讼/乙股权纠纷",
        "matters/非诉/丙尽调",
        "归档池/非诉旧案/丁重组",
    ] {
        fs::create_dir_all(root.join(dir)).unwrap();
    }
    let mut config = load_snapshot(root).unwrap().config;
    config.projects.watch_dirs = vec!["归档池/非诉旧案".into()];
    save_config(ws.clone(), config).unwrap();

    let result = projects::template::auto_ensure_project_indexes(ws.clone()).unwrap();
    assert_eq!(result.ensured.len(), 4);
    let token = result.undo_token.expect("建档后应有撤销凭证");
    assert_eq!(result.changes.upserted.len(), 4);
    for dir in [
        "matters/诉讼/甲合同纠纷",
        "matters/非诉/丙尽调",
        "归档池/非诉旧案/丁重组",
    ] {
        assert!(root.join(dir).join("index.md").is_file(), "{dir} 应有档案");
    }
    assert_eq!(
        snapshot_record(root, "matters/诉讼/甲合同纠纷/index.md")
            .unwrap()
            .module,
        "litigation"
    );
    assert_eq!(
        snapshot_record(root, "matters/非诉/丙尽调/index.md")
            .unwrap()
            .module,
        "non_litigation"
    );
    let watched = snapshot_record(root, "@p1/index.md").expect("自定义分类文件夹登记为链接");
    assert_eq!(watched.module, "non_litigation");
    assert_consistent(root);

    // 撤销后档案消失、文件夹保留。
    projects::undo_project_action(ws.clone(), token).unwrap();
    assert!(!root.join("matters/诉讼/甲合同纠纷/index.md").exists());
    assert!(root.join("matters/诉讼/甲合同纠纷").is_dir());
    assert!(snapshot_record(root, "matters/诉讼/甲合同纠纷/index.md").is_none());
    assert_consistent(root);

    // 关掉开关后不再自动建档。
    let mut config = load_snapshot(root).unwrap().config;
    config.projects.auto_ensure_index = false;
    save_config(ws.clone(), config).unwrap();
    let result = projects::template::auto_ensure_project_indexes(ws.clone()).unwrap();
    assert!(result.ensured.is_empty() && result.undo_token.is_none());
    assert!(!root.join("matters/诉讼/甲合同纠纷/index.md").exists());
}

#[test]
fn index_template_shapes_new_project_body() {
    let vault = crate::records::tests::Vault::new();
    let root = &vault.0;
    let ws: String = root.to_string_lossy().into();
    // 没有模板时先返回内置默认。
    assert!(projects::template::read_index_template(ws.clone())
        .unwrap()
        .contains("办案记录"));

    projects::template::save_index_template(ws.clone(), "# {{title}} 立卷\n\n- 初始记录\n".into())
        .unwrap();
    let dir = root.join("matters/诉讼").join("模板案");
    fs::create_dir_all(&dir).unwrap();
    projects::ensure_project_index(
        ws.clone(),
        dir.to_string_lossy().into(),
        "litigation".into(),
        None,
    )
    .unwrap();
    let raw = fs::read_to_string(dir.join("index.md")).unwrap();
    assert!(raw.contains("# 模板案 立卷"), "模板应替换 {{title}}：{raw}");
    assert!(raw.contains("- 初始记录"));
    assert!(raw.contains("## 案件摘要"), "诉讼正文仍由卷宗结构包裹");

    // 恢复默认：文件删除，读回来是内置文本。
    projects::template::reset_index_template(ws.clone()).unwrap();
    assert!(!root.join(".legalbiz/templates/index.md").exists());
    assert_eq!(
        projects::template::read_index_template(ws).unwrap(),
        projects::DEFAULT_INDEX_TEMPLATE
    );
}

#[test]
fn invalid_or_duplicate_project_never_changes_files_or_registry() {
    let vault = crate::records::tests::Vault::new();
    let root = &vault.0;
    let ext = ExtDir::new("异常档案");
    let path = ext.0.join("index.md");
    let record = records::create(
        root,
        "litigation",
        json!({"title":"原案"}).as_object().unwrap().clone(),
        String::new(),
    )
    .unwrap()
    .upserted
    .remove(0);
    for raw in [
        "---\nclient_name: 甲\nbad: [\n---\n原文".into(),
        "---\nid: broken\n".into(),
        "---\nid: 123\nmodule: litigation\ntitle: 甲\n---\n正文".into(),
        "---\nid: B\nmodule: client\ntitle: 客户\n---\n正文".into(),
        format!(
            "---\nid: {}\nmodule: litigation\ntitle: 同号\n---\n正文",
            record.id
        ),
    ] {
        fs::write(&path, &raw).unwrap();
        assert!(projects::add_project_folder(
            root.display().to_string(),
            ext.0.display().to_string(),
            "litigation".into(),
            None
        )
        .is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), raw);
        assert!(projects::load(root).unwrap().links.is_empty());
        assert_consistent(root);
    }
}

#[test]
fn relocation_requires_original_identity_even_after_reopening() {
    let vault = crate::records::tests::Vault::new();
    let root = &vault.0;
    let ext = ExtDir::new("失联");
    let other = ExtDir::new("错误位置");
    add(root, &ext.0, "litigation");
    let original = fs::read(ext.0.join("index.md")).unwrap();
    fs::write(
        ext.0.join("index.md"),
        "---\nid: OTHER\nmodule: litigation\ntitle: 乙\n---\n内容",
    )
    .unwrap();
    load_snapshot(root).unwrap();
    assert!(projects::add_project_folder(
        root.display().to_string(),
        ext.0.display().to_string(),
        "litigation".into(),
        None
    )
    .is_err());
    drop(ext);
    load_snapshot(root).unwrap();
    for content in [
        None,
        Some("---\nid: OTHER\nmodule: litigation\ntitle: 乙\n---\n内容"),
    ] {
        if let Some(raw) = content {
            fs::write(other.0.join("index.md"), raw).unwrap();
        }
        assert!(projects::relocate_project_link(
            root.display().to_string(),
            "p1".into(),
            other.0.display().to_string()
        )
        .is_err());
    }
    fs::write(other.0.join("index.md"), original).unwrap();
    projects::relocate_project_link(
        root.display().to_string(),
        "p1".into(),
        other.0.display().to_string(),
    )
    .unwrap();
    let snapshot = load_snapshot(root).unwrap();
    assert_eq!(snapshot.records.len(), 1);
    assert!(snapshot.diagnostics.is_empty());
}

#[test]
fn first_prompt_seeds_skills_and_respects_disabled_selection() {
    let vault = crate::records::tests::Vault::new();
    let name = "更新台账".to_string();
    assert!(
        skills::compose_system_prompt(&vault.0, None, std::slice::from_ref(&name))
            .unwrap()
            .contains("技能：更新台账")
    );
    skills::toggle_skill(vault.0.display().to_string(), name.clone(), false).unwrap();
    assert!(!skills::compose_system_prompt(&vault.0, None, &[name])
        .unwrap()
        .contains("技能：更新台账"));
}
