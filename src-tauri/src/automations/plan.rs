use super::*;
use chrono::{Datelike, NaiveTime, TimeZone, Timelike};

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Plan {
    pub kind: String,
    pub time: NaiveTime,
    pub start: NaiveDate,
    pub days: Vec<u32>,
    pub interval: i64,
    pub day: u32,
}
impl Plan {
    pub fn next(&self, after: i64) -> Option<i64> {
        let dt = Local.timestamp_opt(after, 0).single()?;
        let mut date = dt.date_naive();
        let at = |d: NaiveDate| {
            Local
                .from_local_datetime(&d.and_time(self.time))
                .earliest()
                .map(|t| t.timestamp())
        };
        if !(1..=10000).contains(&self.interval) || self.time.second() != 0 {
            return None;
        }
        match self.kind.as_str() {
            "once" => return at(self.start).filter(|x| *x > after),
            "hours" => {
                let first = at(self.start)?;
                let step = self.interval * 3600;
                return Some(if after < first {
                    first
                } else {
                    first + ((after - first) / step + 1) * step
                });
            }
            "hourly" => {
                let base = dt
                    .naive_local()
                    .with_minute(self.time.minute())?
                    .with_second(0)?;
                return (0..48)
                    .filter_map(|n| {
                        Local
                            .from_local_datetime(
                                &base.checked_add_signed(chrono::Duration::hours(n))?,
                            )
                            .earliest()
                    })
                    .map(|v| v.timestamp())
                    .find(|x| *x > after);
            }
            "days" => {
                date = date.max(self.start);
                let diff = (date - self.start).num_days();
                date = date.checked_add_signed(chrono::Duration::days(
                    (self.interval - diff % self.interval) % self.interval,
                ))?
            }
            "weekly" if self.days.is_empty() || self.days.iter().any(|n| *n < 1 || *n > 7) => {
                return None
            }
            "monthly" if !(1..=31).contains(&self.day) => return None,
            "daily" | "weekly" | "monthly" => (),
            _ => return None,
        }
        for _ in 0..100 {
            let hit = match self.kind.as_str() {
                "weekly" => self.days.contains(&date.weekday().number_from_monday()),
                "monthly" => date.day() == self.day,
                _ => true,
            };
            if hit {
                if let Some(x) = at(date).filter(|x| *x > after) {
                    return Some(x);
                }
            }
            date = date.checked_add_signed(chrono::Duration::days(if self.kind == "days" {
                self.interval
            } else {
                1
            }))?;
        }
        None
    }
    pub fn due(&self, mut ts: i64, now: i64) -> (i64, usize, Option<i64>) {
        let mut count = 0;
        loop {
            match self.next(ts) {
                Some(n) if n <= now => {
                    count += 1;
                    ts = n
                }
                x => return (ts, count, x),
            }
        }
    }
}
