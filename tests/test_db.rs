use rusqlite::Connection;

#[test]
fn test_init_db_creates_file() {
    let dir = std::env::temp_dir().join(format!("strmg_db_test_{}", std::process::id()));
    let path = dir.join("test.db");
    std::fs::create_dir_all(&dir).unwrap();

    let conn = strmg::db::init_db(path.to_str().unwrap()).unwrap();
    let mode: String = conn.pragma_query_value(None, "journal_mode", |r| r.get(0)).unwrap();
    assert_eq!(mode, "wal");
    let fk: i32 = conn.pragma_query_value(None, "foreign_keys", |r| r.get(0)).unwrap();
    assert_eq!(fk, 1);

    drop(conn);
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn test_run_migrations_creates_tables() {
    let conn = Connection::open_in_memory().unwrap();
    strmg::db::run_migrations(&conn).unwrap();

    let columns: Vec<String> = conn
        .prepare("PRAGMA table_info(tasks)").unwrap()
        .query_map([], |row| row.get::<_, String>(1)).unwrap()
        .filter_map(|r| r.ok())
        .collect();
    assert!(columns.contains(&"id".to_string()));
    assert!(columns.contains(&"name".to_string()));
    assert!(columns.contains(&"source_path".to_string()));
    assert!(columns.contains(&"target_path".to_string()));
    assert!(columns.contains(&"cron".to_string()));
    assert!(columns.contains(&"download_extensions".to_string()));
    assert!(columns.contains(&"strm_format".to_string()));
    assert!(columns.contains(&"delete_orphaned".to_string()));
    assert!(columns.contains(&"detect_duplicates".to_string()));
    assert!(columns.contains(&"watch_enabled".to_string()));

    let columns: Vec<String> = conn
        .prepare("PRAGMA table_info(runs)").unwrap()
        .query_map([], |row| row.get::<_, String>(1)).unwrap()
        .filter_map(|r| r.ok())
        .collect();
    assert!(columns.contains(&"id".to_string()));
    assert!(columns.contains(&"task_id".to_string()));
    assert!(columns.contains(&"status".to_string()));

    let columns: Vec<String> = conn
        .prepare("PRAGMA table_info(run_logs)").unwrap()
        .query_map([], |row| row.get::<_, String>(1)).unwrap()
        .filter_map(|r| r.ok())
        .collect();
    assert!(columns.contains(&"run_id".to_string()));
    assert!(columns.contains(&"line_index".to_string()));
    assert!(columns.contains(&"message".to_string()));

    let columns: Vec<String> = conn
        .prepare("PRAGMA table_info(settings)").unwrap()
        .query_map([], |row| row.get::<_, String>(1)).unwrap()
        .filter_map(|r| r.ok())
        .collect();
    assert!(columns.contains(&"key".to_string()));
    assert!(columns.contains(&"value".to_string()));
}

#[test]
fn test_run_migrations_idempotent() {
    let conn = Connection::open_in_memory().unwrap();
    strmg::db::run_migrations(&conn).unwrap();
    strmg::db::run_migrations(&conn).unwrap();
}
