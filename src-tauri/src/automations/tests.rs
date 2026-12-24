use super::*;
use crate::{records::tests::Vault, RecordSummary};
fn task() -> Task {
    parse(&json!({"id":"1","revision":1,"name":"测试","original":"","instruction":"检查","project":"","rule":"daily","skills":[],"ai":false,"window":7,"quiet":false,"plan":{"kind":"daily","start":"2026-12-21","time":"08:30:00","interval":1,"days":[5],"day":31},"state":"已启用","next":null,"reason":""})).unwrap()
}
fn stamp(day: &str) -> i64 {
    Local
        .from_local_datetime(&chrono::NaiveDateTime::parse_from_str(day, "%F %R").unwrap())
        .earliest()
        .unwrap()
        .timestamp()
}
#[test]
fn plan_boundaries() {
    let mut p = task().plan;
    for (kind, expect) in [
        ("daily", "2026-12-22 08:30"),
        ("weekly", "2026-12-25 08:30"),
        ("hourly", "2026-12-21 09:30"),
    ] {
        p.kind = kind.into();
        assert_eq!(p.next(stamp("2026-12-21 08:31")), Some(stamp(expect)))
    }
    p.kind = "monthly".into();
    assert_eq!(
        p.next(stamp("2027-01-31 09:00")),
        Some(stamp("2027-03-31 08:30"))
    );
    p.kind = "once".into();
    assert_eq!(p.next(stamp("2026-12-21 08:30")), None);
    p.interval = 3;
    p.kind = "days".into();
    assert_eq!(
        p.next(stamp("2026-12-22 09:00")),
        Some(stamp("2026-12-24 08:30"))
    );
    p.kind = "hours".into();
    assert_eq!(
        p.next(stamp("2026-12-21 08:30")),
        Some(stamp("2026-12-21 11:30"))
    );
}
#[test]
fn catchup() {
    assert_eq!(
        task()
            .plan
            .due(stamp("2026-12-22 08:30"), stamp("2026-12-24 09:00")),
        (
            stamp("2026-12-24 08:30"),
            2,
            Some(stamp("2026-12-25 08:30"))
        )
    )
}
fn record(id: &str, module: &str, fields: Value) -> RecordSummary {
    serde_json::from_value(json!({"id":id,"module":module,"title":id,"fields":fields})).unwrap()
}
fn report(t: &Task, rows: &[RecordSummary]) -> report::Report {
    report::build(t, rows, "2026-12-21".parse().unwrap()).unwrap()
}
#[test]
fn calendar_filters_and_dedup() {
    let mut t = task();
    let mut data = vec![
        record(
            "A",
            "litigation",
            json!({"hearing_date":"2026-12-21","limitation_deadline":"2026-12-28","next_task_due":"2026-12-19"}),
        ),
        record(
            "B",
            "non_litigation",
            json!({"received_at":"2026-12-17","delivery_deadline":"2026-12-22"}),
        ),
        record(
            "C",
            "litigation",
            json!({"limitation_deadline":"2026-12-23"}),
        ),
        record(
            "会",
            "calendar_event",
            json!({"date":"2026-12-21","event_type":"会议","matter_id":"A"}),
        ),
        record(
            "庭",
            "calendar_event",
            json!({"date":"2026-12-21","event_type":"开庭","source_record_id":"A"}),
        ),
        record(
            "待",
            "calendar_event",
            json!({"date":"2026-12-19","event_type":"任务","source_record_id":"A"}),
        ),
    ];
    data[2].status = Some("已结案".into());
    assert!(report(&t, &data).text.starts_with("今日 2　临近 2　逾期 1"));
    t.project = "A".into();
    assert!(report(&t, &data).text.starts_with("今日 2　临近 1　逾期 1"));
    data[5].status = Some("已完成".into());
    assert!(report(&t, &data).text.contains("逾期 0"));
    t.rule = "deadline".into();
    assert_eq!(report(&t, &data).hits, 1);
    t.window = 6;
    assert_eq!(report(&t, &data).hits, 0);
    t.rule = "hearing".into();
    data[4].fields.insert("date".into(), json!("2026-12-24"));
    data[0]
        .fields
        .insert("hearing_status".into(), json!("延期"));
    assert!(report(&t, &data).review);
}
#[test]
fn balance_not_double_counted() {
    let mut t = task();
    t.rule = "balance".into();
    let mut data = vec![
        record(
            "C1",
            "service_contract",
            json!({"amount":10000,"paid_amount":3000}),
        ),
        record("C2", "service_contract", json!({"amount":2000})),
        record(
            "I",
            "invoice",
            json!({"contract_id":"C1","receivable_amount":10000}),
        ),
        record(
            "J",
            "invoice",
            json!({"contract_id":"C1","receivable_amount":10000}),
        ),
    ];
    let first = report(&t, &data);
    assert!(first.review && first.text.contains("7000.00"));
    data[1].fields.insert("paid_amount".into(), json!(0));
    assert!(report(&t, &data).text.contains("9000.00"));
}
#[test]
fn reserve_once_and_reopen() {
    let vault = Vault::new();
    let root = &vault.0;
    let mut t = task();
    let ts = now() - 1;
    t.next = Some(ts);
    ws::write_json(&file(root, "1"), &t).unwrap();
    let mut a = Active {
        root: root.clone(),
        ..Default::default()
    };
    let mut j = begin(&mut a, t.clone(), "计划", ts, Value::Null).unwrap();
    assert!(prepare(root, &t, ts).is_ok());
    j.run.text = "已核对\n---\n正文".into();
    j.run.state = "成功".into();
    write_run(root, &j.run).unwrap();
    for _ in 0..20 {
        assert!(begin(&mut a, t.clone(), "计划", ts, Value::Null).is_err())
    }
    let list = history(root).unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].text, j.run.text);
    assert!(read(root, "1").unwrap().next.unwrap() > now());
    assert!(read(root, "../1").is_err());
    fs::write(file(root, "2"), "invalid").unwrap();
    assert_eq!(scan(root).unwrap().1.len(), 1);
}

#[test]
fn first_consent_creates_private_directory() {
    let vault = Vault::new();
    let permit = vault.0.join("app-config/automation-consent/1");
    grant(&permit, "first").unwrap();
    assert_eq!(fs::read_to_string(&permit).unwrap(), "first");
    grant(&permit, "second").unwrap();
    assert_eq!(fs::read_to_string(&permit).unwrap(), "second");
}

#[test]
fn project_scope_uses_ids_and_rejects_missing_sources() {
    let mut t = task();
    t.project = "A".into();
    t.rule = "custom".into();
    let mut data = vec![
        record("A", "litigation", json!({})),
        record(
            "B",
            "litigation",
            json!({"next_task":"乙专属","next_task_due":"2026-12-22"}),
        ),
        record(
            "会",
            "calendar_event",
            json!({"date":"2026-12-22","matter_id":"B"}),
        ),
    ];
    data[1].title = data[0].title.clone();
    let r = report(&t, &data);
    assert_eq!(r.ids, vec!["A"]);
    assert!(!r.text.contains("乙专属"));
    data.remove(0);
    assert!(report::build(&t, &data, "2026-12-21".parse().unwrap()).is_err());
}
