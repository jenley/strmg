use rusqlite::Connection;

fn setup_db() -> Connection {
    let conn = Connection::open_in_memory().unwrap();
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();
    strmg::db::run_migrations(&conn).unwrap();
    conn
}

#[test]
fn test_insert_and_get_task() {
    let conn = setup_db();
    let new = strmg::models::NewTask {
        name: "Test Task".into(),
        source_path: "/media/movies".into(),
        target_path: "/library/movies".into(),
        cron: "0 3 * * *".into(),
        max_concurrency: 5,
        download_extensions: "mp4,mkv".into(),
        download_subtitles: false,
        overwrite_existing: false,
        enabled: true,
        strm_format: "relative".into(),
        custom_url_prefix: String::new(),
        delete_orphaned: false,
        watch_enabled: false,
        detect_duplicates: false,
    };
    let id = strmg::db::tasks::insert(&conn, &new).unwrap();
    assert!(id > 0);

    let task = strmg::db::tasks::get_by_id(&conn, id).unwrap().unwrap();
    assert_eq!(task.name, "Test Task");
    assert_eq!(task.source_path, "/media/movies");
    assert_eq!(task.target_path, "/library/movies");
    assert_eq!(task.cron, "0 3 * * *");
    assert_eq!(task.max_concurrency, 5);
    assert_eq!(task.strm_format, "relative");
    assert!(task.enabled);
    assert!(!task.download_subtitles);
    assert!(!task.delete_orphaned);
    assert!(!task.detect_duplicates);
}

#[test]
fn test_list_tasks() {
    let conn = setup_db();
    for i in 0..3 {
        let new = strmg::models::NewTask {
            name: format!("Task {}", i),
            source_path: format!("/src/{}", i),
            target_path: format!("/tgt/{}", i),
            ..Default::default()
        };
        strmg::db::tasks::insert(&conn, &new).unwrap();
    }
    let tasks = strmg::db::tasks::list(&conn).unwrap();
    assert_eq!(tasks.len(), 3);
}

#[test]
fn test_delete_task() {
    let conn = setup_db();
    let new = strmg::models::NewTask {
        name: "Delete Me".into(),
        source_path: "/src".into(),
        target_path: "/tgt".into(),
        ..Default::default()
    };
    let id = strmg::db::tasks::insert(&conn, &new).unwrap();
    strmg::db::tasks::delete(&conn, id).unwrap();
    assert!(strmg::db::tasks::get_by_id(&conn, id).unwrap().is_none());
}

#[test]
fn test_update_last_run() {
    let conn = setup_db();
    let new = strmg::models::NewTask {
        name: "Run Tracker".into(),
        source_path: "/src".into(),
        target_path: "/tgt".into(),
        ..Default::default()
    };
    let id = strmg::db::tasks::insert(&conn, &new).unwrap();
    strmg::db::tasks::update_last_run(&conn, id, "2026-07-07T03:00:00Z").unwrap();
    let task = strmg::db::tasks::get_by_id(&conn, id).unwrap().unwrap();
    assert_eq!(task.last_run_at.as_deref(), Some("2026-07-07T03:00:00Z"));
}

#[test]
fn test_get_nonexistent_task() {
    let conn = setup_db();
    let result = strmg::db::tasks::get_by_id(&conn, 999).unwrap();
    assert!(result.is_none());
}
