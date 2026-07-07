use rusqlite::{Connection, Result, params};
use crate::models::Run;

#[derive(Default)]
pub struct RunPatch {
    pub status: Option<String>,
    pub message: Option<String>,
    pub completed_at: Option<String>,
    pub processed_count: Option<i64>,
    pub subtitle_count: Option<i64>,
    pub skipped_count: Option<i64>,
    pub failure_count: Option<i64>,
}

pub fn create(conn: &Connection, run: &Run) -> Result<()> {
    conn.execute(
        "INSERT INTO runs (id, task_id, task_name, trigger_type, started_at, completed_at,
         status, message, processed_count, subtitle_count, skipped_count, failure_count)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
        params![
            run.id, run.task_id, run.task_name, run.trigger_type, run.started_at,
            run.completed_at, run.status, run.message,
            run.processed_count, run.subtitle_count, run.skipped_count, run.failure_count,
        ],
    )?;
    Ok(())
}

pub fn update(conn: &Connection, id: &str, patch: RunPatch) -> Result<()> {
    let mut sets = Vec::new();
    let mut values: Vec<Box<dyn rusqlite::types::ToSql>> = Vec::new();

    if let Some(ref v) = patch.status { sets.push("status = ?"); values.push(Box::new(v.clone())); }
    if let Some(ref v) = patch.message { sets.push("message = ?"); values.push(Box::new(v.clone())); }
    if let Some(ref v) = patch.completed_at { sets.push("completed_at = ?"); values.push(Box::new(v.clone())); }
    if let Some(v) = patch.processed_count { sets.push("processed_count = ?"); values.push(Box::new(v)); }
    if let Some(v) = patch.subtitle_count { sets.push("subtitle_count = ?"); values.push(Box::new(v)); }
    if let Some(v) = patch.skipped_count { sets.push("skipped_count = ?"); values.push(Box::new(v)); }
    if let Some(v) = patch.failure_count { sets.push("failure_count = ?"); values.push(Box::new(v)); }

    if sets.is_empty() { return Ok(()); }

    values.push(Box::new(id.to_string()));
    let sql = format!("UPDATE runs SET {} WHERE id = ?", sets.join(", "));
    let params_ref: Vec<&dyn rusqlite::types::ToSql> = values.iter().map(|v| v.as_ref()).collect();
    conn.execute(&sql, params_ref.as_slice())?;
    Ok(())
}

pub fn get_by_id(conn: &Connection, id: &str) -> Result<Option<Run>> {
    let mut stmt = conn.prepare(
        "SELECT id, task_id, task_name, trigger_type, started_at, completed_at,
         status, message, processed_count, subtitle_count, skipped_count, failure_count
         FROM runs WHERE id = ?1"
    )?;
    let mut rows = stmt.query_map(params![id], |row| {
        Ok(Run {
            id: row.get(0)?,
            task_id: row.get(1)?,
            task_name: row.get(2)?,
            trigger_type: row.get(3)?,
            started_at: row.get(4)?,
            completed_at: row.get(5)?,
            status: row.get(6)?,
            message: row.get(7)?,
            processed_count: row.get(8)?,
            subtitle_count: row.get(9)?,
            skipped_count: row.get(10)?,
            failure_count: row.get(11)?,
        })
    })?;
    match rows.next() {
        Some(row) => Ok(Some(row?)),
        None => Ok(None),
    }
}

pub fn append_log(conn: &Connection, run_id: &str, message: &str) -> Result<()> {
    let next_idx: i64 = conn.query_row(
        "SELECT COALESCE(MAX(line_index), -1) + 1 FROM run_logs WHERE run_id = ?1",
        params![run_id],
        |row| row.get(0),
    )?;
    let now = super::chrono_now();
    conn.execute(
        "INSERT INTO run_logs (run_id, line_index, message, created_at) VALUES (?1, ?2, ?3, ?4)",
        params![run_id, next_idx, message, now],
    )?;
    Ok(())
}

pub fn load_logs(conn: &Connection, run_id: &str) -> Result<Vec<String>> {
    let mut stmt = conn.prepare(
        "SELECT message FROM run_logs WHERE run_id = ?1 ORDER BY line_index ASC"
    )?;
    let rows = stmt.query_map(params![run_id], |row| row.get(0))?
        .collect::<Result<Vec<_>>>()?;
    Ok(rows)
}
