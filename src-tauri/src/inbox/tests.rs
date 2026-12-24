use super::*;
use base64::Engine;
use serde_json::json;
use std::time::{SystemTime, UNIX_EPOCH};

fn temp_workspace() -> PathBuf {
    static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let key = COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("system time before unix epoch")
        .as_nanos();
    std::env::temp_dir().join(format!(
        "legalbiz-inbox-test-{}-{}-{key}",
        std::process::id(),
        nanos
    ))
}

fn setup() -> (PathBuf, String, InboxEntry) {
    let root = temp_workspace();
    crate::workspace::create_workspace_dirs(&root).unwrap();
    let path = root.to_string_lossy().to_string();
    let entry = inbox_import_from_bytes(
        path.clone(),
        "合同.txt".into(),
        "text/plain".into(),
        base64::engine::general_purpose::STANDARD.encode(b"sample"),
    )
    .unwrap();
    (root, path, entry)
}

#[test]
fn skipped_survives_reopen_and_only_restores_verified_material() {
    let (root, path, entry) = setup();
    inbox_skip(path.clone(), entry.id.clone()).unwrap();
    inbox_clear_all(path.clone()).unwrap();
    let restored = || {
        inbox_update_status(
            path.clone(),
            entry.id.clone(),
            "pending".into(),
            Some(entry.created_at[..7].into()),
        )
    };
    assert_eq!(
        inbox_list_pending(path.clone()).unwrap()[0].user_decision,
        "skipped"
    );
    let src = root.join(&entry.source_file.stored_path);
    fs::write(&src, b"change").unwrap();
    assert!(restored().is_err());
    assert!(processed_entry_path(&root, &entry).exists());
    assert!(!pending_path(&root, &entry.id).unwrap().exists());
    fs::write(&src, b"sample").unwrap();
    assert_eq!(restored().unwrap().unwrap().user_decision, "pending");
    assert!(inbox_read_file_bytes(path.clone(), entry.id.clone()).is_ok());
    assert!(restored().is_err());
    assert_eq!(inbox_list_pending(path).unwrap().len(), 1);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn copied_workspace_never_touches_legacy_source() {
    let (source, _, old) = setup();
    let (copy, path, mut entry) = setup();
    assert_eq!(entry.source_file.stored_path, "inbox/sources/合同.txt");
    entry.source_file.stored_path = source
        .join(&old.source_file.stored_path)
        .to_string_lossy()
        .to_string();
    save_entry_json(&copy, &entry).unwrap();
    assert_eq!(
        source_relative(r"C:\Users\user\案件\inbox\sources\合同.txt").unwrap(),
        "inbox/sources/合同.txt"
    );
    assert!(source_relative("inbox/sources/../../config.json").is_err());
    assert_eq!(
        verified_source(&copy, &entry).unwrap(),
        copy.join("inbox/sources/合同.txt")
    );
    inbox_clear_all(path).unwrap();
    assert!(source.join(&old.source_file.stored_path).is_file());
    assert!(!copy.join("inbox/sources/合同.txt").exists());
    fs::remove_dir_all(source).unwrap();
    fs::remove_dir_all(copy).unwrap();
}

#[test]
fn missing_or_changed_material_never_creates_record() {
    let (root, path, entry) = setup();
    let source = root.join(&entry.source_file.stored_path);
    let confirm = || {
        inbox_confirm_create(
            path.clone(),
            entry.id.clone(),
            "non_litigation".into(),
            json!({"title":"咨询"}).as_object().unwrap().clone(),
            String::new(),
        )
    };
    fs::write(&source, b"change").unwrap();
    assert!(confirm().unwrap_err().contains("校验"));
    fs::remove_file(source).unwrap();
    assert!(confirm().unwrap_err().contains("原件"));
    assert_eq!(inbox_list_pending(path).unwrap().len(), 1);
    assert!(crate::workspace::load_snapshot(&root)
        .unwrap()
        .records
        .is_empty());
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn failed_status_write_reuses_record_and_attachment_after_restart() {
    let (root, path, entry) = setup();
    let blocker = processed_entry_path(&root, &entry)
        .parent()
        .unwrap()
        .to_owned();
    fs::write(&blocker, b"occupied").unwrap();
    let confirm = || {
        inbox_confirm_create(
            path.clone(),
            entry.id.clone(),
            "non_litigation".into(),
            json!({"title":"咨询"}).as_object().unwrap().clone(),
            String::new(),
        )
    };
    assert!(confirm().is_err());
    assert!(root.join(&entry.source_file.stored_path).exists());
    assert_eq!(
        crate::workspace::load_snapshot(&root)
            .unwrap()
            .records
            .len(),
        1
    );
    fs::remove_file(blocker).unwrap();
    let snapshot = confirm().unwrap();
    assert_eq!(snapshot.records.len(), 1);
    let dir = root
        .join(snapshot.records[0].path.as_ref().unwrap())
        .parent()
        .unwrap()
        .join("attachments");
    assert_eq!(fs::read_dir(dir).unwrap().count(), 1);
    assert!(confirm().is_err());
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn stale_note_edit_and_delete_are_rejected_and_external_metadata_survives() {
    use crate::notes::{note_delete, note_list, note_save, note_update};
    let (root, path, _) = setup();
    let note = note_save(
        path.clone(),
        "标题".into(),
        "原正文".into(),
        vec![],
        None,
        None,
    )
    .unwrap();
    let old = note_list(path.clone()).unwrap()[0].revision.clone();
    let file = root.join(&note);
    let raw = fs::read_to_string(&file)
        .unwrap()
        .replace("原正文", "外部正文")
        .replace("title:", "extra: 保留字段\ntitle:");
    fs::write(&file, &raw).unwrap();
    let trash = root.join(".legalbiz/trash/旧案件/notes");
    fs::create_dir_all(&trash).unwrap();
    fs::write(trash.join("note.md"), &raw).unwrap();
    let update = |rev| {
        note_update(
            path.clone(),
            note.clone(),
            String::new(),
            "新正文".into(),
            vec![],
            None,
            None,
            rev,
        )
    };
    assert!(update(None).is_err());
    assert!(update(Some(old.clone())).is_err());
    assert!(crate::notes::note_read_body(path.clone(), note.clone(), Some(old.clone())).is_err());
    assert!(note_delete(path.clone(), note.clone(), Some(old)).is_err());
    assert_eq!(fs::read_to_string(&file).unwrap(), raw);
    let listed = note_list(path.clone()).unwrap();
    assert_eq!(listed.len(), 1);
    update(Some(listed[0].revision.clone())).unwrap();
    let text = fs::read_to_string(&file).unwrap();
    assert!(text.contains("标题") && text.contains("保留字段") && text.contains("新正文"));
    let rev = note_list(path.clone()).unwrap()[0].revision.clone();
    note_delete(path, note, Some(rev)).unwrap();
    assert!(!file.exists());
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn notes_and_drafts_follow_actual_matter_across_years_and_do_not_overwrite() {
    use crate::notes::{note_save, note_update};
    let (root, path, _) = setup();
    let (target, id) = create_record_internal(
        &root,
        "non_litigation",
        json!({"title":"咨询","received_at":"2014-03-20"})
            .as_object()
            .unwrap()
            .clone(),
        String::new(),
    )
    .unwrap();
    let matter = target.parent().unwrap();
    assert!(matter.starts_with(root.join("matters/2014")));
    let note = note_save(
        path.clone(),
        "笔记".into(),
        "甲".into(),
        vec![],
        Some(id.clone()),
        Some("non_litigation".into()),
    )
    .unwrap();
    assert!(root.join(&note).starts_with(matter.join("notes")));
    let revision = crate::notes::note_list(path.clone()).unwrap()[0]
        .revision
        .clone();
    let note = note_update(
        path.clone(),
        note,
        "笔记".into(),
        "乙".into(),
        vec![],
        Some(id.clone()),
        Some("non_litigation".into()),
        Some(revision),
    )
    .unwrap();
    assert!(fs::read_to_string(root.join(&note)).unwrap().contains("乙"));
    let save = |data: &str| {
        crate::drafting::drafting_save_draft(
            path.clone(),
            base64::engine::general_purpose::STANDARD.encode(data),
            "同名/协议".into(),
            Some(id.clone()),
            None,
        )
        .unwrap()
    };
    let first = save("一");
    let second = save("二");
    assert_ne!(first, second);
    assert!(root.join(&first).starts_with(matter.join("drafts")));
    assert_eq!(fs::read_to_string(root.join(first)).unwrap(), "一");
    assert_eq!(fs::read_to_string(root.join(second)).unwrap(), "二");
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn confirm_create_writes_record_to_target_module_and_processes_entry() {
    let root = temp_workspace();
    crate::workspace::create_workspace_dirs(&root).expect("create workspace dirs");
    let workspace_path = root.to_string_lossy().to_string();
    let file_bytes = "案号：(2026)沪0105民初1234号\n法院：上海市长宁区人民法院".as_bytes();
    let entry = inbox_import_from_bytes(
        workspace_path.clone(),
        "起诉状.txt".into(),
        "text/plain".into(),
        base64::engine::general_purpose::STANDARD.encode(file_bytes),
    )
    .expect("import inbox file");
    let processed_month = entry.created_at.chars().take(7).collect::<String>();
    let mut fields = Map::new();
    fields.insert("title".into(), json!("岚山科技诉北辰贸易服务合同纠纷"));
    fields.insert("case_number".into(), json!("(2026)沪0105民初1234号"));
    fields.insert("opened_at".into(), json!("2026-05-12"));

    let snapshot = inbox_confirm_create(
        workspace_path,
        entry.id.clone(),
        "litigation".into(),
        fields,
        "由智能收件箱确认创建。".into(),
    )
    .expect("confirm create");

    let record = snapshot
        .records
        .iter()
        .find(|record| {
            record.module == "litigation" && record.title == "岚山科技诉北辰贸易服务合同纠纷"
        })
        .expect("created litigation record appears in snapshot");
    let record_path = root.join(record.path.as_ref().expect("record path"));
    assert!(record_path.is_file());
    assert!(record_path
        .parent()
        .unwrap()
        .join("06待办与期限")
        .join("待整理清单.md")
        .is_file());
    assert!(record_path
        .parent()
        .unwrap()
        .join("attachments")
        .join("起诉状.txt")
        .is_file());
    assert!(!root
        .join("inbox/pending")
        .join(format!("{}.json", entry.id))
        .exists());
    assert!(root
        .join("inbox/processed")
        .join(processed_month)
        .join(format!("{}.json", entry.id))
        .is_file());

    let _ = fs::remove_dir_all(root);
}
