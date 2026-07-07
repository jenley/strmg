use rusqlite::{Connection, Result, params};
use crate::models::{Task, NewTask};

pub fn insert(conn: &Connection, task: &NewTask) -> Result<i64> {
    let now = super::chrono_now();
    conn.execute(
        "INSERT INTO tasks (name, source_path, target_path, cron, max_concurrency,
         download_extensions, download_subtitles, overwrite_existing, enabled,
         strm_format, custom_url_prefix, delete_orphaned, watch_enabled, detect_duplicates,
         created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
        params![
            task.name, task.source_path, task.target_path, task.cron, task.max_concurrency,
            task.download_extensions, task.download_subtitles as i32, task.overwrite_existing as i32,
            task.enabled as i32, task.strm_format, task.custom_url_prefix,
            task.delete_orphaned as i32, task.watch_enabled as i32, task.detect_duplicates as i32,
            now, now,
        ],
    )?;
    Ok(conn.last_insert_rowid())
}

pub fn list(conn: &Connection) -> Result<Vec<Task>> {
    let mut stmt = conn.prepare(
        "SELECT id, name, source_path, target_path, cron, max_concurrency,
         download_extensions, download_subtitles, overwrite_existing, enabled,
         strm_format, custom_url_prefix, delete_orphaned, watch_enabled, detect_duplicates,
         created_at, updated_at, last_run_at FROM tasks ORDER BY created_at DESC"
    )?;
    let rows = stmt.query_map([], |row| {
        Ok(Task {
            id: row.get(0)?,
            name: row.get(1)?,
            source_path: row.get(2)?,
            target_path: row.get(3)?,
            cron: row.get(4)?,
            max_concurrency: row.get(5)?,
            download_extensions: row.get(6)?,
            download_subtitles: row.get::<_, i32>(7)? != 0,
            overwrite_existing: row.get::<_, i32>(8)? != 0,
            enabled: row.get::<_, i32>(9)? != 0,
            strm_format: row.get(10)?,
            custom_url_prefix: row.get(11)?,
            delete_orphaned: row.get::<_, i32>(12)? != 0,
            watch_enabled: row.get::<_, i32>(13)? != 0,
            detect_duplicates: row.get::<_, i32>(14)? != 0,
            created_at: row.get(15)?,
            updated_at: row.get(16)?,
            last_run_at: row.get(17)?,
        })
    })?.collect::<Result<Vec<_>>>()?;
    Ok(rows)
}

pub fn get_by_id(conn: &Connection, id: i64) -> Result<Option<Task>> {
    let mut stmt = conn.prepare(
        "SELECT id, name, source_path, target_path, cron, max_concurrency,
         download_extensions, download_subtitles, overwrite_existing, enabled,
         strm_format, custom_url_prefix, delete_orphaned, watch_enabled, detect_duplicates,
         created_at, updated_at, last_run_at FROM tasks WHERE id = ?1"
    )?;
    let mut rows = stmt.query_map(params![id], |row| {
        Ok(Task {
            id: row.get(0)?,
            name: row.get(1)?,
            source_path: row.get(2)?,
            target_path: row.get(3)?,
            cron: row.get(4)?,
            max_concurrency: row.get(5)?,
            download_extensions: row.get(6)?,
            download_subtitles: row.get::<_, i32>(7)? != 0,
            overwrite_existing: row.get::<_, i32>(8)? != 0,
            enabled: row.get::<_, i32>(9)? != 0,
            strm_format: row.get(10)?,
            custom_url_prefix: row.get(11)?,
            delete_orphaned: row.get::<_, i32>(12)? != 0,
            watch_enabled: row.get::<_, i32>(13)? != 0,
            detect_duplicates: row.get::<_, i32>(14)? != 0,
            created_at: row.get(15)?,
            updated_at: row.get(16)?,
            last_run_at: row.get(17)?,
        })
    })?;
    match rows.next() {
        Some(row) => Ok(Some(row?)),
        None => Ok(None),
    }
}

pub fn update(conn: &Connection, id: i64, task: &NewTask) -> Result<()> {
    let now = super::chrono_now();
    conn.execute(
        "UPDATE tasks SET name = ?1, source_path = ?2, target_path = ?3, cron = ?4,
         max_concurrency = ?5, download_extensions = ?6, download_subtitles = ?7,
         overwrite_existing = ?8, enabled = ?9, strm_format = ?10, custom_url_prefix = ?11,
         delete_orphaned = ?12, watch_enabled = ?13, detect_duplicates = ?14, updated_at = ?15
         WHERE id = ?16",
        params![
            task.name, task.source_path, task.target_path, task.cron, task.max_concurrency,
            task.download_extensions, task.download_subtitles as i32, task.overwrite_existing as i32,
            task.enabled as i32, task.strm_format, task.custom_url_prefix,
            task.delete_orphaned as i32, task.watch_enabled as i32, task.detect_duplicates as i32,
            now, id,
        ],
    )?;
    Ok(())
}

pub fn delete(conn: &Connection, id: i64) -> Result<()> {
    conn.execute("DELETE FROM tasks WHERE id = ?1", params![id])?;
    Ok(())
}

pub fn update_last_run(conn: &Connection, id: i64, ts: &str) -> Result<()> {
    conn.execute(
        "UPDATE tasks SET last_run_at = ?1, updated_at = ?1 WHERE id = ?2",
        params![ts, id],
    )?;
    Ok(())
}
