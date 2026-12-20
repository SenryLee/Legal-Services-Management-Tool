use super::*;
use crate::record_index::{self, with_index, Refresh};
use crate::workspace::{read_record, record_by_id, render_markdown};
use serde_json::json;
use std::path::{Path, PathBuf};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

pub(super) struct Vault(pub(super) PathBuf);

impl Vault {
    pub(super) fn new() -> Self {
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let root = std::env::temp_dir().join(format!(
            "legalbiz-记录测试-{}-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        create_workspace_dirs(&root).unwrap();
        load_snapshot(&root).unwrap();
        Self(root)
    }
    fn create(&self, module: &str, fields: Value, body: &str) -> RecordChanges {
        records::create(
            &self.0,
            module,
            fields.as_object().unwrap().clone(),
            body.into(),
        )
        .unwrap()
    }
    fn edit(
        &self,
        record: &RecordSummary,
        key: &str,
        value: &str,
        body: &str,
    ) -> AppResult<RecordChanges> {
        let mut fields = record.fields.clone();
        fields.insert(key.into(), value.into());
        records::update(
            &self.0,
            record.path.as_deref().unwrap(),
            &record.module,
            fields,
            body.into(),
            record.revision.as_deref(),
        )
    }
}

impl Drop for Vault {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn assert_consistent(root: &Path) {
    let cached = with_index(root, |idx| Ok(idx.snapshot())).unwrap();
    let actual = load_snapshot(root).unwrap();
    assert_eq!(
        serde_json::to_value(cached).unwrap(),
        serde_json::to_value(actual).unwrap()
    );
}

#[test]
fn invoice_trash_reserves_id_and_restores_original_attachments() {
    let vault = Vault::new();
    let root = &vault.0;
    let invoice = vault
        .create(
            "invoice",
            json!({"title":"甲","invoice_date":"2026-12-12"}),
            "内部说明",
        )
        .upserted
        .remove(0);
    let path = invoice.path.as_deref().unwrap();
    let dir = attachments::resolve_attachments_dir(root, path).unwrap();
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("发票原件.pdf"), b"original").unwrap();
    fs::write(dir.join("附件.md"), "---\nid: ABC\nmodule: invoice\n---\n").unwrap();
    assert_eq!(load_snapshot(root).unwrap().records.len(), 1);
    let deleted = records::delete(root, path, invoice.revision.as_deref()).unwrap();
    assert_eq!(deleted.removed, vec![invoice.id.clone()]);
    assert!(!dir.exists());
    let trash_id = deleted.trash_id.unwrap();
    let old_trash = root.join(".legalbiz/trash/20260102-000000");
    fs::create_dir_all(&old_trash).unwrap();
    fs::write(old_trash.join("旧版原件.md"), "保留此文件").unwrap();
    open_workspace_sync(root.to_string_lossy().into()).unwrap();
    let listed = trash::list(root).unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].id, invoice.id);
    assert_eq!(listed[0].trash_id, trash_id);
    assert_eq!(listed[0].title, "甲");
    assert_eq!(
        fs::read_to_string(old_trash.join("旧版原件.md")).unwrap(),
        "保留此文件"
    );
    let next = vault
        .create(
            "invoice",
            json!({"title":"乙","invoice_date":"2026-12-12"}),
            "",
        )
        .upserted
        .remove(0);
    assert_ne!(next.id, invoice.id);
    assert!(
        !attachments::resolve_attachments_dir(root, next.path.as_deref().unwrap())
            .unwrap()
            .exists()
    );
    fs::write(root.join(path), "外部文件").unwrap();
    assert!(records::restore(root, &trash_id).is_err());
    assert_eq!(fs::read_to_string(root.join(path)).unwrap(), "外部文件");
    fs::remove_file(root.join(path)).unwrap();
    let restored = records::restore(root, &trash_id).unwrap();
    assert_eq!(restored.upserted[0].id, invoice.id);
    assert!(trash::list(root).unwrap().is_empty());
    assert_eq!(fs::read(dir.join("发票原件.pdf")).unwrap(), b"original");
    assert_consistent(root);
}

#[test]
fn non_litigation_keeps_event_identity_manual_notes_and_status_across_years() {
    let vault = Vault::new();
    let root = &vault.0;
    let created = vault.create(
        "non_litigation",
        json!({
            "title":"项目","delivery_deadline":"2026-12-16","received_at":"2026-12-01"
        }),
        "原始说明",
    );
    assert_eq!(created.upserted.len(), 3);
    let source = &created.upserted[0];
    let event = &created.upserted[1];
    let received = &created.upserted[2];
    vault.edit(event, "status", "已完成", "人工补记").unwrap();
    let manual = vault.create(
        "calendar_event",
        json!({"title":"自行提醒","date":"2026-12-16","related_matter":"项目"}),
        "独立提醒",
    );
    let events_dir = root
        .join(source.path.as_ref().unwrap())
        .parent()
        .unwrap()
        .join("events");
    fs::write(events_dir.join("沟通.md"), "手工记录").unwrap();
    let changed = vault
        .edit(source, "delivery_deadline", "2027-01-19", "原始说明")
        .unwrap();
    assert_eq!(changed.upserted.len(), 2);
    let updated = record_by_id(root, &event.id).unwrap();
    assert_eq!(updated.fields["date"], "2027-01-19");
    assert_eq!(updated.fields["status"], "已完成");
    assert_eq!(updated.body.as_deref(), Some("人工补记"));
    assert_eq!(updated.fields["source_field"], "delivery_deadline");
    let cleared = vault
        .edit(&changed.upserted[0], "received_at", "", "原始说明")
        .unwrap();
    assert_eq!(cleared.removed, vec![received.id.clone()]);
    assert!(record_by_id(root, &manual.upserted[0].id).is_ok());
    assert_eq!(
        fs::read_to_string(events_dir.join("沟通.md")).unwrap(),
        "手工记录"
    );
    assert_consistent(root);
    let source = &cleared.upserted[0];
    let deletion = records::delete(
        root,
        source.path.as_deref().unwrap(),
        source.revision.as_deref(),
    )
    .unwrap();
    assert_eq!(deletion.removed.len(), 2);
    assert!(record_by_id(root, &manual.upserted[0].id).is_ok());
    records::restore(root, &deletion.trash_id.unwrap()).unwrap();
    assert_eq!(
        record_by_id(root, &event.id).unwrap().body.as_deref(),
        Some("人工补记")
    );
    assert_consistent(root);
}

#[test]
fn agent_updates_legacy_calendar_and_preserves_extra_fields() {
    let vault = Vault::new();
    let root = &vault.0;
    let created = vault.create(
        "litigation",
        json!({"title":"事项","hearing_date":"2026-09-12","legacy":"保留"}),
        "正文",
    );
    let source = &created.upserted[0];
    let event = &created.upserted[1];
    let mut fields = event.fields.clone();
    fields.remove("source_field");
    fs::write(
        root.join(event.path.as_ref().unwrap()),
        render_markdown(&fields, "外部备注").unwrap(),
    )
    .unwrap();
    load_snapshot(root).unwrap();
    tools::case_tools::update_record_field_impl(root, &source.id, "hearing_date", "2026-09-19")
        .unwrap();
    let fresh = record_by_id(root, &event.id).unwrap();
    assert_eq!(fresh.fields["date"], "2026-09-19");
    assert_eq!(fresh.fields["source_field"], "hearing_date");
    assert_eq!(fresh.body.as_deref(), Some("外部备注"));
    assert_eq!(
        record_by_id(root, &source.id).unwrap().fields["legacy"],
        "保留"
    );
    assert!(tools::case_tools::update_record_field_impl(root, &source.id, "id", "其他").is_err());
    assert_consistent(root);
}

#[test]
fn stale_edits_and_deletes_never_replace_external_changes() {
    let vault = Vault::new();
    let root = &vault.0;
    let changes = vault.create(
        "invoice",
        json!({"title":"甲","invoice_date":"2026-12-12"}),
        "Original正文",
    );
    let record = &changes.upserted[0];
    assert!(record.body.is_none());
    let path = record.path.as_ref().unwrap();
    assert_eq!(
        record_index::search_bodies(root, "ORIGINAL").unwrap(),
        vec![path.clone()]
    );
    let external = render_markdown(&record.fields, "External正文-加长").unwrap();
    fs::write(root.join(path), &external).unwrap();
    assert!(vault.edit(record, "title", "乙", "旧稿").is_err());
    assert!(records::delete(root, path, record.revision.as_deref()).is_err());
    assert!(records::delete(root, path, None).is_err());
    assert_eq!(fs::read_to_string(root.join(path)).unwrap(), external);
    let refresh = record_index::refresh(root).unwrap();
    if let Some(Refresh::Delta(delta)) = refresh {
        assert_eq!(delta.upserted.len(), 1);
        assert_ne!(delta.upserted[0].revision, record.revision);
    }
    assert_eq!(
        record_index::search_bodies(root, "external").unwrap(),
        vec![path.clone()]
    );
    assert_eq!(
        read_record(root, path).unwrap().body.as_deref(),
        Some("External正文-加长")
    );
    assert_consistent(root);
}

#[test]
fn duplicate_ids_and_invalid_deadlines_fail_before_save() {
    let vault = Vault::new();
    let root = &vault.0;
    let item = vault.create(
        "non_litigation",
        json!({"title":"项目","delivery_deadline":"2026-12-31"}),
        "",
    );
    let record = &item.upserted[0];
    assert!(vault
        .edit(record, "delivery_deadline", "2026-02-30", "不应保存")
        .is_err());
    assert_eq!(
        record_by_id(root, &record.id).unwrap().revision,
        record.revision
    );
    let copy = root.join("matters/2026/副本");
    fs::create_dir_all(&copy).unwrap();
    fs::copy(
        root.join(record.path.as_ref().unwrap()),
        copy.join("index.md"),
    )
    .unwrap();
    assert!(!load_snapshot(root).unwrap().diagnostics.is_empty());
    assert!(record_by_id(root, &record.id).is_err());
    assert!(vault.edit(record, "title", "危险操作", "").is_err());
}

#[test]
fn demo_and_backup_are_readable_after_reopening() {
    let vault = Vault::new();
    let root = &vault.0;
    let snapshot = seed_demo_records(root.to_string_lossy().into()).unwrap();
    assert!(!snapshot.records.is_empty());
    assert!(snapshot.diagnostics.is_empty());
    fs::write(root.join(".legalbiz/config.json"), "损坏配置").unwrap();
    let fresh = load_snapshot(root).unwrap();
    assert!(!fresh.diagnostics.is_empty());
    assert_eq!(
        fs::read_to_string(root.join(".legalbiz/config.json.bak")).unwrap(),
        "损坏配置"
    );
    assert_eq!(fresh.records.len(), snapshot.records.len());
}

#[test]
fn contract_references_match_the_client_and_can_be_cleared() {
    let vault = Vault::new();
    let contract = vault
        .create(
            "service_contract",
            json!({"title":"常年顾问","client_name":"甲","client_id":"A"}),
            "",
        )
        .upserted
        .remove(0);
    let mut invoice = json!({"title":"六月开票","client_name":"甲","client_id":"B","contract_title":"常年顾问","contract_id":contract.id});
    assert!(records::create(
        &vault.0,
        "invoice",
        invoice.as_object().unwrap().clone(),
        String::new()
    )
    .is_err());
    invoice["client_id"] = "A".into();
    let record = vault.create("invoice", invoice, "").upserted.remove(0);
    let mut fields = record.fields.clone();
    fields.remove("contract_id");
    fields.insert("contract_title".into(), "".into());
    let change = records::update(
        &vault.0,
        record.path.as_deref().unwrap(),
        "invoice",
        fields,
        String::new(),
        record.revision.as_deref(),
    )
    .unwrap();
    assert!(!change.upserted[0].fields.contains_key("contract_id"));
}

#[test]
fn manual_reopen_verifies_same_size_same_timestamp_and_workspace_switch() {
    let vault = Vault::new();
    let root = &vault.0;
    let invoice = vault
        .create(
            "invoice",
            json!({"title":"甲","invoice_date":"2026-12-12"}),
            "不可跨库检索",
        )
        .upserted
        .remove(0);
    let path = root.join(invoice.path.as_ref().unwrap());
    let old_time = fs::metadata(&path).unwrap().modified().unwrap();
    let raw = fs::read_to_string(&path).unwrap();
    fs::write(&path, raw.replace("甲", "乙")).unwrap();
    fs::File::options()
        .write(true)
        .open(&path)
        .unwrap()
        .set_modified(old_time)
        .unwrap();
    let reopened = open_workspace_sync(root.to_string_lossy().into()).unwrap();
    assert_eq!(reopened.records[0].title, "乙");
    assert_ne!(reopened.records[0].revision, invoice.revision);
    let other = Vault::new();
    assert!(record_index::search_bodies(&other.0, "不可跨库检索")
        .unwrap()
        .is_empty());
    assert_eq!(
        record_index::search_bodies(root, "不可跨库检索")
            .unwrap()
            .len(),
        1
    );
    assert_eq!(load_snapshot(root).unwrap().records[0].title, "乙");
}

#[test]
fn missing_sidecar_blocks_partial_restore_and_retry_succeeds() {
    let vault = Vault::new();
    let root = &vault.0;
    let record = vault
        .create(
            "invoice",
            json!({"title":"票据","invoice_date":"2026-12-12"}),
            "",
        )
        .upserted
        .remove(0);
    let path = record.path.as_deref().unwrap();
    let dir = attachments::resolve_attachments_dir(root, path).unwrap();
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("凭证.txt"), "原件").unwrap();
    let id = records::delete(root, path, record.revision.as_deref())
        .unwrap()
        .trash_id
        .unwrap();
    let saved = root
        .join(".legalbiz/trash")
        .join(&id)
        .join(dir.strip_prefix(root).unwrap());
    let moved = saved.with_file_name("临时改名");
    fs::rename(&saved, &moved).unwrap();
    assert!(trash::list(root).unwrap().is_empty());
    assert!(records::restore(root, &id).is_err());
    assert!(!root.join(path).exists());
    fs::rename(&moved, &saved).unwrap();
    records::restore(root, &id).unwrap();
    assert_eq!(fs::read_to_string(dir.join("凭证.txt")).unwrap(), "原件");
}

#[test]
#[ignore = "离线性能对照，在 release 构建下单独执行"]
fn compare_incremental_with_full_reload() {
    for n in [100, 1000, 5000] {
        let vault = Vault::new();
        let root = &vault.0;
        let dir = root.join("invoices/2026");
        fs::create_dir_all(&dir).unwrap();
        let body = "x".repeat(1024);
        for i in 1..=n {
            let id = format!("INV-2026-{:04}", i);
            fs::write(dir.join(format!("{}.md",id)),format!(
                "---\nid: {id}\nmodule: invoice\ntitle: 测试发票{i}\ninvoice_date: 2026-06-01\n---\n\n{body}\n")).unwrap();
        }
        let mut record = load_snapshot(root).unwrap().records.remove(0);
        let mut incremental = Vec::new();
        let mut full = Vec::new();
        let mut focus = Vec::new();
        let mut sizes = (0, 0);
        for round in 0..8 {
            let start = Instant::now();
            let delta = vault
                .edit(&record, "title", &format!("发票{round}"), &body)
                .unwrap();
            let t_delta = start.elapsed().as_micros();
            let start = Instant::now();
            let snapshot = load_snapshot(root).unwrap();
            let t_full = start.elapsed().as_micros();
            let start = Instant::now();
            assert!(record_index::refresh(root).unwrap().is_none());
            let t_focus = start.elapsed().as_micros();
            if round > 0 {
                incremental.push(t_delta);
                full.push(t_full);
                focus.push(t_focus);
            }
            sizes = (
                serde_json::to_vec(&delta).unwrap().len(),
                serde_json::to_vec(&snapshot).unwrap().len(),
            );
            record = delta.upserted.into_iter().next().unwrap();
        }
        incremental.sort();
        full.sort();
        focus.sort();
        println!("{n} records | update {} us | full reload {} us | focus {} us | delta {} B | snapshot {} B",incremental[3],full[3],focus[3],sizes.0,sizes.1);
    }
}

#[test]
fn failed_retirement_rolls_back_the_written_matter_and_calendar() {
    let vault = Vault::new();
    let root = &vault.0;
    let created = vault.create(
        "non_litigation",
        json!({"title":"项目","delivery_deadline":"2026-12-16","received_at":"2026-12-01"}),
        "原说明",
    );
    let source = &created.upserted[0];
    let mut fields = source.fields.clone();
    fields.insert("delivery_deadline".into(), "2026-12-19".into());
    fields.insert("received_at".into(), "".into());
    // 模拟回收目录不可用，失败发生在事项和另一条日程落盘之后。
    fs::write(root.join(".legalbiz/trash"), "阻止创建目录").unwrap();
    assert!(records::update(
        root,
        source.path.as_deref().unwrap(),
        &source.module,
        fields,
        "更新说明".into(),
        source.revision.as_deref()
    )
    .is_err());
    for record in &created.upserted {
        assert_eq!(
            read_record(root, record.path.as_deref().unwrap())
                .unwrap()
                .revision,
            record.revision
        );
    }
    assert_consistent(root);
}

#[test]
fn focus_refresh_reports_external_rename_addition_and_deletion() {
    let vault = Vault::new();
    let root = &vault.0;
    let invoice = vault
        .create(
            "invoice",
            json!({"title":"甲","invoice_date":"2026-12-12"}),
            "原件",
        )
        .upserted
        .remove(0);
    let moved = root.join("invoices/2026/人民币发票.md");
    fs::rename(root.join(invoice.path.unwrap()), &moved).unwrap();
    let added = root.join("invoices/2026/另存.md");
    fs::write(
        &added,
        "---\nid: NEW\nmodule: invoice\ntitle: 新增\n---\n正文",
    )
    .unwrap();
    let refresh = record_index::refresh(root)
        .unwrap()
        .expect("应返回新增与改名记录");
    let records = match refresh {
        Refresh::Full(snapshot) => snapshot.records,
        Refresh::Delta(delta) => delta.upserted,
    };
    assert_eq!(records.len(), 2);
    assert!(records
        .iter()
        .any(|r| r.id == invoice.id && r.path.as_deref().unwrap().ends_with("人民币发票.md")));
    fs::remove_file(added).unwrap();
    match record_index::refresh(root)
        .unwrap()
        .expect("应识别外部删除")
    {
        Refresh::Full(snapshot) => assert_eq!(snapshot.records.len(), 1),
        Refresh::Delta(delta) => assert_eq!(delta.removed, vec!["NEW"]),
    }
    assert_consistent(root);
}

#[test]
fn blank_fields_fall_through_to_business_date_title_and_status() {
    let vault = Vault::new();
    let fields = json!({"title":"  ","name":"有效名称","status":"","invoice_status":"待开票",
        "received_at":"","date":"短","delivery_deadline":"2027-05-20"});
    let fields = fields.as_object().unwrap();
    let raw = render_markdown(fields, "").unwrap();
    let record = workspace::parse_record(
        &vault.0,
        &vault.0.join("invoices/2027/INV-2027-0001.md"),
        &raw,
        "invoices/2027/INV-2027-0001.md",
    )
    .unwrap();
    assert_eq!(record.title, "有效名称");
    assert_eq!(record.status.as_deref(), Some("待开票"));
    assert_eq!(record.date.as_deref(), Some("2027-05-20"));
    let result = vault.create(
        "non_litigation",
        json!({"title":"专项","received_at":"","delivery_deadline":"2027-05-20"}),
        "",
    );
    assert!(result.upserted[0].id.starts_with("NON-2027-"));
}

#[test]
fn misplaced_business_markdown_is_reported_without_importing_attachments() {
    let vault = Vault::new();
    let root = &vault.0;
    let raw = "---\nid: INV-2024-0199\nmodule: invoice\ntitle: 手工移动的原件\n---\n";
    fs::write(root.join("旧版票据.md"), raw).unwrap();
    let attachments = root.join("invoices/2024/INV-2024-0199-attachments");
    fs::create_dir_all(&attachments).unwrap();
    fs::write(attachments.join("附件副本.md"), raw).unwrap();
    let snapshot = load_snapshot(root).unwrap();
    assert!(snapshot.records.is_empty());
    assert_eq!(snapshot.diagnostics.len(), 1);
    assert_eq!(snapshot.diagnostics[0].path.as_deref(), Some("旧版票据.md"));
    assert_eq!(fs::read_to_string(root.join("旧版票据.md")).unwrap(), raw);
}

#[test]
fn contract_deletion_requires_resolving_invoice_links() {
    let v = Vault::new();
    let c = v
        .create("service_contract", json!({"title":"委托"}), "")
        .upserted
        .remove(0);
    let invoice = v
        .create("invoice", json!({"title":"一期","contract_id":c.id}), "")
        .upserted
        .remove(0);
    let delete = || records::delete(&v.0, c.path.as_deref().unwrap(), c.revision.as_deref());
    let warning = delete().unwrap_err();
    assert!(warning.contains("一期") && warning.contains(&invoice.id));
    let other = v
        .create("service_contract", json!({"title":"委托"}), "")
        .upserted
        .remove(0);
    records::delete(
        &v.0,
        other.path.as_deref().unwrap(),
        other.revision.as_deref(),
    )
    .unwrap();
    v.edit(&invoice, "contract_id", "", "").unwrap();
    delete().unwrap();
    assert!(record_by_id(&v.0, &invoice.id).is_ok());
}

#[test]
fn ledger_keeps_enabled_late_fields_without_duplicate_titles() {
    let v = Vault::new();
    let mut config = load_snapshot(&v.0).unwrap().config;
    let fields = &mut config.modules.get_mut("litigation").unwrap().fields;
    let mut extra = fields[0].clone();
    extra.key = "custom".into();
    extra.label = "末列".into();
    extra.required = false;
    extra.ledger = true;
    fields.push(extra);
    save_config(v.0.display().to_string(), config).unwrap();
    let r = v.create("litigation",json!({"title":"诉讼样本","opened_at":"2027-01-02","limitation_deadline":"2027-01-15","custom":"自定义值"}),"").upserted.remove(0);
    let md = fs::read_to_string(
        generate_ledger_snapshot(v.0.display().to_string(), "2027-01".into(), r.module).unwrap(),
    )
    .unwrap();
    assert_eq!(md.matches("诉讼样本").count(), 1);
    assert!(md.contains("2027-01-15") && md.contains("自定义值") && md.contains("末列"));
}

#[test]
fn organizer_respects_module_managed_files_and_stale_plans() {
    let v = Vault::new();
    let ws = v.0.display().to_string();
    let n = v
        .create("non_litigation", json!({"title":"非诉"}), "")
        .upserted
        .remove(0);
    assert!(litigation_organizer::scan_litigation_case(ws.clone(), n.path.unwrap()).is_err());
    let p = v
        .create("litigation", json!({"title":"诉讼"}), "")
        .upserted
        .remove(0)
        .path
        .unwrap();
    let dir = v.0.join(&p).parent().unwrap().to_owned();
    for folder in ["notes", "attachments", "drafts", "events"] {
        fs::create_dir_all(dir.join(folder)).unwrap();
        fs::write(dir.join(folder).join("证据.txt"), "原件").unwrap();
    }
    let mut files = Vec::new();
    for i in 0..2 {
        let file = format!("{}{}.txt", "长名称".repeat(16), i);
        fs::write(dir.join(&file), "初稿").unwrap();
        files.push(file);
    }
    let scan = serde_json::to_value(
        litigation_organizer::scan_litigation_case(ws.clone(), p.clone()).unwrap(),
    )
    .unwrap();
    assert_eq!(scan["pendingFiles"].as_array().unwrap().len(), 2);
    let plan = serde_json::to_value(
        litigation_organizer::propose_litigation_case_plan(
            ws.clone(),
            p.clone(),
            files.clone(),
            false,
            Default::default(),
        )
        .unwrap(),
    )
    .unwrap();
    let actions = plan["actions"].as_array().unwrap();
    let ids: std::collections::HashSet<_> =
        actions.iter().map(|a| a["id"].as_str().unwrap()).collect();
    assert_eq!(ids.len(), actions.len());
    fs::write(dir.join(&files[0]), "更新").unwrap();
    assert!(litigation_organizer::execute_litigation_case_actions(
        ws.clone(),
        p.clone(),
        serde_json::from_value(plan["actions"].clone()).unwrap()
    )
    .is_err());
    assert!(files.iter().all(|f| dir.join(f).is_file()));
    let selected: Vec<_> = actions
        .iter()
        .filter(|action| action["id"].as_str().unwrap().ends_with(&files[1]))
        .cloned()
        .collect();
    let execution = litigation_organizer::execute_litigation_case_actions(
        ws,
        p,
        serde_json::from_value(json!(selected)).unwrap(),
    )
    .unwrap();
    let result = serde_json::to_value(execution).unwrap();
    assert!(
        result["results"]
            .as_array()
            .unwrap()
            .iter()
            .all(|r| r["ok"] == true),
        "{result}"
    );
    assert!(dir.join(&files[0]).exists() && !dir.join(&files[1]).exists());
    load_snapshot(&v.0).unwrap();
    for folder in ["notes", "attachments", "drafts", "events"] {
        assert_eq!(
            fs::read_to_string(dir.join(folder).join("证据.txt")).unwrap(),
            "原件"
        );
    }
}

#[test]
fn cancelled_hearing_is_history_until_rescheduled() {
    let vault = Vault::new();
    let initial = vault.create(
        "litigation",
        json!({"title":"排期","hearing_status":"取消","hearing_date":"2026-05-01"}),
        "",
    );
    let event = &initial.upserted[1];
    assert_eq!(event.fields["status"], "已取消");
    let result = vault
        .edit(&initial.upserted[0], "hearing_status", "已排期未开庭", "")
        .unwrap();
    assert_eq!(result.upserted[1].id, event.id);
    assert_eq!(result.upserted[1].fields["status"], "待处理");
    assert_eq!(load_snapshot(&vault.0).unwrap().records.len(), 2);
}

#[test]
fn non_litigation_stats_migrate_once_preserving_custom_fields_and_values() {
    let v = Vault::new();
    let mut config = load_snapshot(&v.0).unwrap().config;
    let fields = &mut config.modules.get_mut("non_litigation").unwrap().fields;
    fields.retain(|f| f.key != "word_count");
    let page = fields.iter_mut().find(|f| f.key == "page_count").unwrap();
    page.label = "自定义页数".into();
    page.ledger = false;
    save_config(v.0.display().to_string(), config).unwrap();
    let config = load_snapshot(&v.0).unwrap().config;
    let fields = &config.modules["non_litigation"].fields;
    assert_eq!(fields.iter().filter(|f| f.key == "word_count").count(), 1);
    assert!(fields
        .iter()
        .any(|f| f.key == "page_count" && f.label == "自定义页数" && !f.ledger));
    let item = v
        .create(
            "non_litigation",
            json!({"title":"文书","page_count":3,"word_count":901}),
            "",
        )
        .upserted
        .remove(0);
    v.edit(&item, "word_count", "950", "").unwrap();
    let records = load_snapshot(&v.0).unwrap().records;
    assert_eq!(records[0].fields["word_count"], "950");
    assert_eq!(records[0].fields["page_count"], 3);
}
