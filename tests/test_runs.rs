use rusqlite::Connection;

fn setup_db() -> Connection {
    let conn = Connection::open_in_memory().unwrap();
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();
    strmg::db::run_migrations(&conn).unwrap();
    let new = strmg::models::NewTask {
        name: "FK Task".into(),
        source_path: "/src".into(),
        target_path: "/tgt".into(),
        ..Default::default()
    };
    strmg::db::tasks::insert(&conn, &new).unwrap();
    conn
}

#[test]
fn test_create_and_get_run() {
    let conn = setup_db();
    let run = strmg::models::Run {
        id: "1-1234-abcd".into(),
        task_id: 1,
        task_name: "FK Task".into(),
        trigger_type: "manual".into(),
        started_at: "2026-07-07T03:00:00Z".into(),
        completed_at: None,
        status: "running".into(),
        message: "执行中".into(),
        processed_count: 0,
        subtitle_count: 0,
        skipped_count: 0,
        failure_count: 0,
    };
    strmg::db::runs::create(&conn, &run).unwrap();

    let fetched = strmg::db::runs::get_by_id(&conn, "1-1234-abcd").unwrap().unwrap();
    assert_eq!(fetched.status, "running");
    assert_eq!(fetched.task_id, 1);
    assert_eq!(fetched.message, "执行中");
}

#[test]
fn test_update_run_status() {
    let conn = setup_db();
    let run = strmg::models::Run {
        id: "1-5678-ef01".into(),
        task_id: 1,
        task_name: "FK Task".into(),
        trigger_type: "manual".into(),
        started_at: "2026-07-07T03:00:00Z".into(),
        completed_at: None,
        status: "running".into(),
        message: "执行中".into(),
        processed_count: 0,
        subtitle_count: 0,
        skipped_count: 0,
        failure_count: 0,
    };
    strmg::db::runs::create(&conn, &run).unwrap();

    strmg::db::runs::update(&conn, "1-5678-ef01", strmg::db::runs::RunPatch {
        status: Some("success".into()),
        message: Some("完成".into()),
        completed_at: Some("2026-07-07T03:05:00Z".into()),
        processed_count: Some(42),
        ..Default::default()
    }).unwrap();

    let fetched = strmg::db::runs::get_by_id(&conn, "1-5678-ef01").unwrap().unwrap();
    assert_eq!(fetched.status, "success");
    assert_eq!(fetched.message, "完成");
    assert_eq!(fetched.processed_count, 42);
    assert_eq!(fetched.completed_at.as_deref(), Some("2026-07-07T03:05:00Z"));
}

#[test]
fn test_append_run_log() {
    let conn = setup_db();
    let run = strmg::models::Run {
        id: "1-log-test".into(),
        task_id: 1,
        task_name: "FK Task".into(),
        trigger_type: "manual".into(),
        started_at: "2026-07-07T03:00:00Z".into(),
        completed_at: None,
        status: "running".into(),
        message: "执行中".into(),
        processed_count: 0,
        subtitle_count: 0,
        skipped_count: 0,
        failure_count: 0,
    };
    strmg::db::runs::create(&conn, &run).unwrap();

    strmg::db::runs::append_log(&conn, "1-log-test", "文件 movie.mp4 处理完成").unwrap();
    strmg::db::runs::append_log(&conn, "1-log-test", "文件 show.mkv 处理完成").unwrap();

    let logs = strmg::db::runs::load_logs(&conn, "1-log-test").unwrap();
    assert_eq!(logs.len(), 2);
    assert_eq!(logs[0], "文件 movie.mp4 处理完成");
    assert_eq!(logs[1], "文件 show.mkv 处理完成");
}
