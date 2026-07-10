pub mod schema;
pub mod tasks;
pub mod runs;

use rusqlite::{Connection, Result};

pub fn init_db(path: &str) -> Result<Connection> {
    if let Some(parent) = std::path::Path::new(path).parent() {
        std::fs::create_dir_all(parent).map_err(|e| rusqlite::Error::InvalidPath(e.to_string().into()))?;
    }
    let conn = Connection::open(path)?;
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    conn.pragma_update(None, "busy_timeout", 5000)?;
    Ok(conn)
}

pub fn run_migrations(conn: &Connection) -> Result<()> {
    schema::create_tables(conn)?;
    // Add duplicate_count column to existing databases
    let _ = conn.execute(
        "ALTER TABLE runs ADD COLUMN duplicate_count INTEGER NOT NULL DEFAULT 0",
        [],
    );
    Ok(())
}

pub fn chrono_now() -> String {
    chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

pub fn get_setting(conn: &Connection, key: &str) -> Option<String> {
    conn.query_row(
        "SELECT value FROM settings WHERE key = ?1",
        [key],
        |row| row.get(0),
    ).ok()
}

pub fn get_max_run_history(conn: &Connection) -> i64 {
    get_setting(conn, "max_run_history")
        .and_then(|v| v.parse().ok())
        .unwrap_or(20)
}

/// Clean up old log files based on retention settings.
/// Deletes strmg-YYYY-MM-DD.log files older than `retention_days`.
pub fn cleanup_old_logs(conn: &Connection) {
    let enabled = get_setting(conn, "log_cleanup_enabled")
        .map(|v| v == "true" || v == "1")
        .unwrap_or(true);
    if !enabled {
        return;
    }

    let retention_days = get_setting(conn, "log_retention_days")
        .and_then(|v| v.parse::<i64>().ok())
        .unwrap_or(30);

    let log_dir = get_setting(conn, "log_dir")
        .unwrap_or_else(|| "/app/data/logs".to_string());

    let cutoff = chrono::Utc::now() - chrono::Duration::days(retention_days);
    let cutoff_str = cutoff.format("%Y-%m-%d").to_string();

    let entries = match std::fs::read_dir(&log_dir) {
        Ok(e) => e,
        Err(_) => return,
    };

    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if !name.starts_with("strmg-") || !name.ends_with(".log") {
            continue;
        }
        let date = name.strip_prefix("strmg-").unwrap().strip_suffix(".log").unwrap();
        if date < cutoff_str.as_str() {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}
