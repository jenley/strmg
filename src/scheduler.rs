use crate::log_msg;
use std::collections::HashSet;
use std::sync::{Arc, Mutex};
use rusqlite::Connection;
use chrono::{Utc, Datelike, Timelike};

use crate::db;

/// Parsed cron expression (standard 5-field: minute hour day_of_month month day_of_week)
struct CronExpr {
    minutes: HashSet<u32>,
    hours: HashSet<u32>,
    days: HashSet<u32>,
    months: HashSet<u32>,
    weekdays: HashSet<u32>,
}

fn parse_cron_field(field: &str, min: u32, max: u32) -> Result<HashSet<u32>, String> {
    let mut values = HashSet::new();
    for part in field.split(',') {
        let part = part.trim();
        if part == "*" {
            for v in min..=max {
                values.insert(v);
            }
        } else if let Some(step_str) = part.strip_prefix("*/") {
            let step: u32 = step_str.parse().map_err(|_| format!("invalid step: {}", step_str))?;
            if step == 0 { return Err("step cannot be 0".into()); }
            let mut v = min;
            while v <= max {
                values.insert(v);
                v += step;
            }
        } else if part.contains('-') {
            let range: Vec<&str> = part.split('-').collect();
            if range.len() != 2 { return Err(format!("invalid range: {}", part)); }
            let start: u32 = range[0].parse().map_err(|_| format!("invalid range start: {}", range[0]))?;
            let end: u32 = range[1].parse().map_err(|_| format!("invalid range end: {}", range[1]))?;
            for v in start..=end {
                values.insert(v);
            }
        } else {
            let v: u32 = part.parse().map_err(|_| format!("invalid value: {}", part))?;
            values.insert(v);
        }
    }
    Ok(values)
}

fn parse_cron(expr: &str) -> Result<CronExpr, String> {
    let fields: Vec<&str> = expr.split_whitespace().collect();
    if fields.len() != 5 {
        return Err(format!("expected 5 fields, got {}", fields.len()));
    }
    Ok(CronExpr {
        minutes: parse_cron_field(fields[0], 0, 59)?,
        hours: parse_cron_field(fields[1], 0, 23)?,
        days: parse_cron_field(fields[2], 1, 31)?,
        months: parse_cron_field(fields[3], 1, 12)?,
        weekdays: parse_cron_field(fields[4], 0, 6)?,
    })
}

fn cron_matches(cron: &CronExpr, now: &chrono::DateTime<Utc>) -> bool {
    cron.minutes.contains(&now.minute())
        && cron.hours.contains(&now.hour())
        && cron.days.contains(&now.day())
        && cron.months.contains(&now.month())
        && cron.weekdays.contains(&now.weekday().num_days_from_sunday())
}

/// Run the scheduler loop. Checks every 30 seconds for tasks that need to be triggered.
pub async fn run_scheduler(conn: Arc<Mutex<Connection>>, hub: Arc<crate::ws::WsHub>) {
    let mut last_triggered: std::collections::HashMap<i64, chrono::DateTime<Utc>> = std::collections::HashMap::new();

    loop {
        tokio::time::sleep(std::time::Duration::from_secs(30)).await;

        let now = Utc::now();
        let tasks = {
            let c = conn.lock().unwrap();
            db::tasks::list(&c).unwrap_or_default()
        };

        for task in tasks {
            if !task.enabled || task.cron.is_empty() {
                continue;
            }

            let cron = match parse_cron(&task.cron) {
                Ok(c) => c,
                Err(_) => continue,
            };

            if !cron_matches(&cron, &now) {
                continue;
            }

            // Avoid triggering the same task within the same minute
            if let Some(last) = last_triggered.get(&task.id) {
                if now.signed_duration_since(*last).num_seconds() < 60 {
                    continue;
                }
            }

            last_triggered.insert(task.id, now);

            // Trigger the task
            let run_id = format!("{}-{}-cron", task.id, db::chrono_now());
            let run = crate::models::Run {
                id: run_id.clone(),
                task_id: task.id,
                task_name: task.name.clone(),
                trigger_type: "cron".into(),
                started_at: db::chrono_now(),
                completed_at: None,
                status: "running".into(),
                message: "定时触发".into(),
                processed_count: 0,
                subtitle_count: 0,
                skipped_count: 0,
                failure_count: 0,
                duplicate_count: 0,
            };

            {
                let c = conn.lock().unwrap();
                if let Err(e) = db::runs::create(&c, &run) {
                    log_msg!("创建运行记录失败: {}", e);
                    continue;
                }
            }

            let conn_clone = conn.clone();
            let task_clone = task.clone();
            let run_id_clone = run_id.clone();
            let hub_clone = hub.clone();
            tokio::spawn(async move {
                let stats = crate::runner::execute_task(conn_clone.clone(), &task_clone, &run_id_clone, Some(hub_clone)).await;
                let c = conn_clone.lock().unwrap();
                match stats {
                    Ok(s) => {
                        let status = if s.failure > 0 { "error" } else { "success" };
                        let dup_msg = if s.duplicate > 0 { format!(", 重复 {}", s.duplicate) } else { String::new() };
                        let msg = format!("完成: 生成 {}, 字幕 {}, 跳过 {}, 失败 {}{}", s.processed, s.subtitle, s.skipped, s.failure, dup_msg);
                        if let Err(e) = db::runs::update(&c, &run_id_clone, db::runs::RunPatch {
                            status: Some(status.into()),
                            message: Some(msg),
                            completed_at: Some(db::chrono_now()),
                            processed_count: Some(s.processed as i64),
                            subtitle_count: Some(s.subtitle as i64),
                            skipped_count: Some(s.skipped as i64),
                            failure_count: Some(s.failure as i64),
                            duplicate_count: Some(s.duplicate as i64),
                        }) {
                            log_msg!("运行记录更新失败: {}", e);
                        }
                        if let Err(e) = db::tasks::update_last_run(&c, task_clone.id, &db::chrono_now()) {
                            log_msg!("最后运行时间更新失败: {}", e);
                        }
                    }
                    Err(e) => {
                        if let Err(e2) = db::runs::update(&c, &run_id_clone, db::runs::RunPatch {
                            status: Some("error".into()),
                            message: Some(format!("执行失败: {}", e)),
                            completed_at: Some(db::chrono_now()),
                            ..Default::default()
                        }) {
                            log_msg!("运行记录更新失败: {}", e2);
                        }
                    }
                }
                // Clean up old runs and logs regardless of success/failure
                let max_history = db::get_max_run_history(&c);
                let _ = db::runs::cleanup_old_runs(&c, max_history);
                db::cleanup_old_logs(&c);
            });

            log_msg!("定时任务触发: {} ({})", task.name, task.cron);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_cron_wildcard() {
        let cron = parse_cron("* * * * *").unwrap();
        assert_eq!(cron.minutes.len(), 60);
        assert_eq!(cron.hours.len(), 24);
        assert_eq!(cron.days.len(), 31);
        assert_eq!(cron.months.len(), 12);
        assert_eq!(cron.weekdays.len(), 7);
    }

    #[test]
    fn parse_cron_specific_values() {
        let cron = parse_cron("0 2 * * *").unwrap();
        assert!(cron.minutes.contains(&0));
        assert!(cron.hours.contains(&2));
        assert_eq!(cron.minutes.len(), 1);
        assert_eq!(cron.hours.len(), 1);
    }

    #[test]
    fn parse_cron_step() {
        let cron = parse_cron("*/15 * * * *").unwrap();
        assert!(cron.minutes.contains(&0));
        assert!(cron.minutes.contains(&15));
        assert!(cron.minutes.contains(&30));
        assert!(cron.minutes.contains(&45));
        assert_eq!(cron.minutes.len(), 4);
    }

    #[test]
    fn parse_cron_range() {
        let cron = parse_cron("0 9-17 * * *").unwrap();
        assert_eq!(cron.hours.len(), 9); // 9..=17
        assert!(cron.hours.contains(&9));
        assert!(cron.hours.contains(&17));
        assert!(!cron.hours.contains(&8));
    }

    #[test]
    fn parse_cron_comma_list() {
        let cron = parse_cron("0 0 * * 1,3,5").unwrap();
        assert!(cron.weekdays.contains(&1));
        assert!(cron.weekdays.contains(&3));
        assert!(cron.weekdays.contains(&5));
        assert_eq!(cron.weekdays.len(), 3);
    }

    #[test]
    fn parse_cron_invalid_field_count() {
        assert!(parse_cron("0 * *").is_err());
        assert!(parse_cron("0 * * * * extra").is_err());
    }

    #[test]
    fn parse_cron_invalid_step() {
        assert!(parse_cron("*/0 * * * *").is_err());
    }

    #[test]
    fn parse_cron_invalid_value() {
        assert!(parse_cron("abc * * * *").is_err());
    }

    #[test]
    fn cron_matches_exact_time() {
        let cron = parse_cron("30 14 15 6 *").unwrap(); // June 15 at 14:30
        let dt = chrono::NaiveDateTime::parse_from_str("2026-06-15 14:30:00", "%Y-%m-%d %H:%M:%S").unwrap();
        let now = chrono::DateTime::<Utc>::from_naive_utc_and_offset(dt, Utc);
        assert!(cron_matches(&cron, &now));
    }

    #[test]
    fn cron_matches_wrong_minute() {
        let cron = parse_cron("30 14 * * *").unwrap();
        let dt = chrono::NaiveDateTime::parse_from_str("2026-06-15 14:31:00", "%Y-%m-%d %H:%M:%S").unwrap();
        let now = chrono::DateTime::<Utc>::from_naive_utc_and_offset(dt, Utc);
        assert!(!cron_matches(&cron, &now));
    }

    #[test]
    fn cron_matches_wildcard() {
        let cron = parse_cron("* * * * *").unwrap();
        let dt = chrono::NaiveDateTime::parse_from_str("2026-01-01 00:00:00", "%Y-%m-%d %H:%M:%S").unwrap();
        let now = chrono::DateTime::<Utc>::from_naive_utc_and_offset(dt, Utc);
        assert!(cron_matches(&cron, &now));
    }

    #[test]
    fn cron_matches_weekday() {
        // 2026-06-15 is a Monday (weekday 1)
        let cron = parse_cron("0 0 * * 1").unwrap();
        let dt = chrono::NaiveDateTime::parse_from_str("2026-06-15 00:00:00", "%Y-%m-%d %H:%M:%S").unwrap();
        let now = chrono::DateTime::<Utc>::from_naive_utc_and_offset(dt, Utc);
        assert!(cron_matches(&cron, &now));
    }

    #[test]
    fn cron_matches_wrong_weekday() {
        // 2026-06-15 is Monday (1), not Tuesday (2)
        let cron = parse_cron("0 0 * * 2").unwrap();
        let dt = chrono::NaiveDateTime::parse_from_str("2026-06-15 00:00:00", "%Y-%m-%d %H:%M:%S").unwrap();
        let now = chrono::DateTime::<Utc>::from_naive_utc_and_offset(dt, Utc);
        assert!(!cron_matches(&cron, &now));
    }
}
