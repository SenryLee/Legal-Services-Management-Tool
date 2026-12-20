use super::*;
use crate::RecordSummary as Record;
use chrono::Datelike;
use std::collections::BTreeMap;

fn field<'a>(r: &'a Record, key: &str) -> &'a str {
    r.fields.get(key).and_then(Value::as_str).unwrap_or("")
}
fn closed(r: &Record) -> bool {
    matches!(
        r.status.as_deref(),
        Some("已完成" | "已取消" | "归档" | "已结案" | "已交付" | "已复盘")
    )
}
fn cents(v: &Value) -> Option<i64> {
    let raw = crate::value_to_string(v).replace(',', "");
    let (whole, part) = raw.split_once('.').unwrap_or((&raw, ""));
    if part.len() > 2
        || !whole
            .chars()
            .chain(part.chars())
            .all(|c| c.is_ascii_digit())
    {
        return None;
    }
    format!("{whole}{part:0<2}").parse().ok()
}
#[derive(Default)]
pub struct Report {
    pub text: String,
    pub ids: Vec<String>,
    pub review: bool,
    pub data: String,
    pub hits: usize,
}
impl Report {
    fn add(&mut self, id: &str, line: String, review: bool) {
        self.review |= review;
        self.hits += 1;
        self.text.push_str(&format!("\n{id}　{line}"));
        if !self.ids.iter().any(|x| x == id) {
            self.ids.push(id.into())
        }
    }
}
pub fn build(task: &Task, items: &[Record], date: NaiveDate) -> AppResult<Report> {
    let mut out = Report::default();
    let scoped = |r: &Record| task.project.is_empty() || r.id == task.project;
    let projects = items
        .iter()
        .filter(|r| matches!(r.module.as_str(), "litigation" | "non_litigation") && scoped(r))
        .collect::<Vec<_>>();
    if !task.project.is_empty() && projects.len() != 1 {
        return Err("项目失联或编号不唯一，请重新选择".into());
    }
    if task.rule == "balance" {
        if !task.project.is_empty() {
            return Err("合同检查需要明确选择整个工作区".into());
        }
        let mut sum = 0i64;
        for r in items.iter().filter(|r| r.module == "service_contract") {
            let amounts = r
                .fields
                .get("amount")
                .and_then(cents)
                .zip(r.fields.get("paid_amount").and_then(cents));
            let status = field(r, "invoice_status");
            let invoices = items
                .iter()
                .filter(|i| i.module == "invoice" && field(i, "contract_id") == r.id)
                .map(|i| format!("{} {}", i.id, field(i, "invoice_status")))
                .collect::<Vec<_>>();
            if let Some((a, b)) = amounts.filter(|(a, b)| b <= a) {
                sum = sum.checked_add(a - b).ok_or("金额超出范围")?;
                out.add(
                    &r.id,
                    format!(
                        "{}　合同 {:.2} 已收 {:.2} 未收 {:.2} 元　{} {}",
                        r.title,
                        a as f64 / 100.,
                        b as f64 / 100.,
                        (a - b) as f64 / 100.,
                        status,
                        invoices.join("、")
                    ),
                    false,
                );
            } else {
                out.add(&r.id, format!("{}　金额缺失或异常，待核实", r.title), true)
            }
        }
        out.text.insert_str(
            0,
            &format!("可核未收余额　{}.{:02} 元", sum / 100, sum % 100),
        );
        return Ok(out);
    }
    if task.rule == "weekly" || task.rule == "custom" {
        let monday = date - chrono::Duration::days(date.weekday().num_days_from_monday().into());
        out.text = format!("资料截止日期 {date}　当周周一 {monday}");
        out.ids = projects.iter().map(|r| r.id.clone()).collect();
    }
    let mut linked = HashSet::new();
    let mut rows = BTreeMap::<(&str, &str), (&Record, &str, &str, &str)>::new();
    let mut dates = Vec::new();
    for e in items.iter().filter(|r| r.module == "calendar_event") {
        let src = field(e, "source_record_id");
        let matter = field(e, "matter_id");
        if !task.project.is_empty() && (if src.is_empty() { matter } else { src }) != task.project {
            continue;
        }
        let kind = field(e, "event_type");
        let source = projects.iter().find(|p| p.id == src);
        let key = match field(e, "source_field") {
            "" if !src.is_empty() => match (source.map(|p| p.module.as_str()), kind) {
                (_, "开庭") => "hearing_date",
                (Some("litigation"), "期限") => "limitation_deadline",
                (Some("litigation"), "任务") => "next_task_due",
                (_, "交付" | "期限") => "delivery_deadline",
                (_, "任务") => "received_at",
                _ => "",
            },
            k => k,
        };
        if !src.is_empty() {
            if source.is_none()
                || (!matter.is_empty() && src != matter)
                || !linked.insert((src, key))
            {
                out.review = true;
                continue;
            }
        }
        if key == "received_at" || closed(e) || source.is_some_and(|r| closed(r)) {
            continue;
        }
        if !src.is_empty() {
            rows.insert(
                (src, key),
                (source.unwrap(), key, field(e, "date"), &e.title),
            );
        } else if task.rule == "daily" || task.rule == "custom" || task.rule == "weekly" {
            dates.push((e, "manual", field(e, "date"), e.title.as_str()))
        }
    }
    for p in projects.iter().filter(|p| !closed(p)) {
        for key in [
            "hearing_date",
            "limitation_deadline",
            "next_task_due",
            "delivery_deadline",
        ] {
            if linked.contains(&(p.id.as_str(), key)) {
                continue;
            }
            let d = field(p, key);
            if d.is_empty() && (key != "next_task_due" || field(p, "next_task").is_empty()) {
                continue;
            }
            rows.insert((&p.id, key), (p, key, d, &p.title));
        }
    }
    dates.extend(rows.into_values());
    dates.sort_by_key(|x| x.2);
    let mut counts = [0; 3];
    for (r, key, d, title) in dates {
        if task.rule == "deadline" && key != "limitation_deadline"
            || task.rule == "hearing" && key != "hearing_date"
        {
            continue;
        }
        let Ok(day) = d.parse::<NaiveDate>() else {
            out.add(&r.id, format!("待核实　{title} 缺少有效日期"), true);
            continue;
        };
        let diff = (day - date).num_days();
        if diff > task.window || task.rule == "hearing" && diff <= 0 {
            continue;
        }
        if key == "hearing_date"
            && matches!(
                field(r, "hearing_status"),
                "延期" | "取消" | "已开庭" | "未安排"
            )
        {
            out.add(&r.id, format!("庭期待核实　{title} {day}"), true);
            continue;
        }
        let label = match key {
            "hearing_date" => "开庭",
            "limitation_deadline" => "关键期限",
            "delivery_deadline" => "交付",
            "next_task_due" => field(r, "next_task"),
            _ => field(r, "event_type"),
        };
        let group = if diff == 0 {
            counts[0] += 1;
            "今日".into()
        } else if diff > 0 {
            counts[1] += 1;
            format!("剩余 {diff} 天")
        } else {
            counts[2] += 1;
            format!("逾期 {} 天", -diff)
        };
        out.add(&r.id, format!("{day}　{group}　{label}　{title}"), false)
    }
    if task.rule == "daily" || task.rule == "deadline" {
        out.text.insert_str(
            0,
            &format!("今日 {}　临近 {}　逾期 {}", counts[0], counts[1], counts[2]),
        )
    }
    if out.hits == 0 {
        out.text.push_str("\n未发现符合条件的日程。")
    }
    Ok(out)
}
