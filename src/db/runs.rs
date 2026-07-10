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
    pub duplicate_count: Option<i64>,
}

pub fn create(conn: &Connection, run: &Run) -> Result<()> {
    conn.execute(
        "INSERT INTO runs (id, task_id, task_name, trigger_type, started_at, completed_at,
         status, message, processed_count, subtitle_count, skipped_count, failure_count, duplicate_count)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
        params![
            run.id, run.task_id, run.task_name, run.trigger_type, run.started_at,
            run.completed_at, run.status, run.message,
            run.processed_count, run.subtitle_count, run.skipped_count, run.failure_count,
            run.duplicate_count,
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
    if let Some(v) = patch.duplicate_count { sets.push("duplicate_count = ?"); values.push(Box::new(v)); }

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
         status, message, processed_count, subtitle_count, skipped_count, failure_count, duplicate_count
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
            duplicate_count: row.get(12)?,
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

/// Clean up old completed runs, keeping only the most recent `max_history` entries.
/// Running tasks are never deleted.
pub fn cleanup_old_runs(conn: &Connection, max_history: i64) -> Result<i64> {
    let count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM runs WHERE status != 'running'",
        [],
        |row| row.get(0),
    )?;

    if count <= max_history {
        return Ok(0);
    }

    let to_delete = count - max_history;
    conn.execute(
        "DELETE FROM run_logs WHERE run_id IN (
            SELECT id FROM runs WHERE status != 'running'
            ORDER BY started_at ASC LIMIT ?1
        )",
        params![to_delete],
    )?;
    let deleted = conn.execute(
        "DELETE FROM runs WHERE id IN (
            SELECT id FROM runs WHERE status != 'running'
            ORDER BY started_at ASC LIMIT ?1
        )",
        params![to_delete],
    )?;

    Ok(deleted as i64)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE runs (
                id TEXT PRIMARY KEY,
                task_id INTEGER NOT NULL,
                task_name TEXT NOT NULL,
                trigger_type TEXT NOT NULL,
                started_at TEXT NOT NULL,
                completed_at TEXT,
                status TEXT NOT NULL,
                message TEXT NOT NULL,
                processed_count INTEGER DEFAULT 0,
                subtitle_count INTEGER DEFAULT 0,
                skipped_count INTEGER DEFAULT 0,
                failure_count INTEGER DEFAULT 0,
                duplicate_count INTEGER DEFAULT 0
            );
            CREATE TABLE run_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                run_id TEXT NOT NULL,
                line_index INTEGER NOT NULL,
                message TEXT NOT NULL,
                created_at TEXT NOT NULL
            );"
        ).unwrap();
        conn
    }

    fn insert_run(conn: &Connection, id: &str, status: &str, started_at: &str) {
        conn.execute(
            "INSERT INTO runs (id, task_id, task_name, trigger_type, started_at, status, message)
             VALUES (?1, 1, 'test', 'manual', ?2, ?3, '')",
            params![id, started_at, status],
        ).unwrap();
    }

    #[test]
    fn create_and_get_run() {
        let conn = setup_db();
        let run = Run {
            id: "run-1".into(),
            task_id: 1,
            task_name: "test".into(),
            trigger_type: "manual".into(),
            started_at: "2026-01-01T00:00:00Z".into(),
            completed_at: None,
            status: "running".into(),
            message: "test".into(),
            processed_count: 0,
            subtitle_count: 0,
            skipped_count: 0,
            failure_count: 0,
            duplicate_count: 0,
        };
        create(&conn, &run).unwrap();
        let got = get_by_id(&conn, "run-1").unwrap().unwrap();
        assert_eq!(got.id, "run-1");
        assert_eq!(got.status, "running");
    }

    #[test]
    fn update_run_patch() {
        let conn = setup_db();
        insert_run(&conn, "run-1", "running", "2026-01-01T00:00:00Z");

        update(&conn, "run-1", RunPatch {
            status: Some("success".into()),
            message: Some("done".into()),
            processed_count: Some(10),
            ..Default::default()
        }).unwrap();

        let got = get_by_id(&conn, "run-1").unwrap().unwrap();
        assert_eq!(got.status, "success");
        assert_eq!(got.message, "done");
        assert_eq!(got.processed_count, 10);
    }

    #[test]
    fn cleanup_old_runs_no_excess() {
        let conn = setup_db();
        insert_run(&conn, "run-1", "success", "2026-01-01T00:00:00Z");
        insert_run(&conn, "run-2", "success", "2026-01-01T01:00:00Z");

        let deleted = cleanup_old_runs(&conn, 5).unwrap();
        assert_eq!(deleted, 0);
    }

    #[test]
    fn cleanup_old_runs_deletes_oldest() {
        let conn = setup_db();
        insert_run(&conn, "run-1", "success", "2026-01-01T00:00:00Z");
        insert_run(&conn, "run-2", "success", "2026-01-01T01:00:00Z");
        insert_run(&conn, "run-3", "success", "2026-01-01T02:00:00Z");

        let deleted = cleanup_old_runs(&conn, 2).unwrap();
        assert_eq!(deleted, 1);

        let remaining = get_by_id(&conn, "run-1").unwrap();
        assert!(remaining.is_none());
        assert!(get_by_id(&conn, "run-2").unwrap().is_some());
        assert!(get_by_id(&conn, "run-3").unwrap().is_some());
    }

    #[test]
    fn cleanup_old_runs_preserves_running() {
        let conn = setup_db();
        insert_run(&conn, "run-1", "running", "2026-01-01T00:00:00Z");
        insert_run(&conn, "run-2", "success", "2026-01-01T01:00:00Z");
        insert_run(&conn, "run-3", "success", "2026-01-01T02:00:00Z");

        let deleted = cleanup_old_runs(&conn, 1).unwrap();
        assert_eq!(deleted, 1);

        // Running task is never deleted
        assert!(get_by_id(&conn, "run-1").unwrap().is_some());
        assert!(get_by_id(&conn, "run-3").unwrap().is_some());
    }

    #[test]
    fn append_and_load_logs() {
        let conn = setup_db();
        insert_run(&conn, "run-1", "running", "2026-01-01T00:00:00Z");

        append_log(&conn, "run-1", "line 1").unwrap();
        append_log(&conn, "run-1", "line 2").unwrap();
        append_log(&conn, "run-1", "line 3").unwrap();

        let logs = load_logs(&conn, "run-1").unwrap();
        assert_eq!(logs, vec!["line 1", "line 2", "line 3"]);
    }
}
