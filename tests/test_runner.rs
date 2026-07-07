use std::fs;
use std::sync::{Arc, Mutex};
use tokio::sync::mpsc;

#[test]
fn test_strm_format_relative() {
    let task = strmg::models::Task {
        id: 1, name: "t".into(), source_path: "/src".into(), target_path: "/tgt".into(),
        cron: String::new(), max_concurrency: 5, download_extensions: "mp4".into(),
        download_subtitles: false, overwrite_existing: false, enabled: true,
        strm_format: "relative".into(), custom_url_prefix: String::new(),
        delete_orphaned: false, watch_enabled: false, detect_duplicates: false,
        created_at: String::new(), updated_at: String::new(), last_run_at: None,
    };

    let content = strmg::runner::strm::build_strm_content(&task, "/src/movie.mp4", "", "movie.mp4");
    assert_eq!(content, "movie.mp4");

    let content = strmg::runner::strm::build_strm_content(&task, "/src/sub/movie.mp4", "sub", "movie.mp4");
    assert_eq!(content, "sub/movie.mp4");
}

#[test]
fn test_strm_format_absolute() {
    let task = strmg::models::Task {
        id: 1, name: "t".into(), source_path: "/src".into(), target_path: "/tgt".into(),
        cron: String::new(), max_concurrency: 5, download_extensions: "mp4".into(),
        download_subtitles: false, overwrite_existing: false, enabled: true,
        strm_format: "absolute".into(), custom_url_prefix: String::new(),
        delete_orphaned: false, watch_enabled: false, detect_duplicates: false,
        created_at: String::new(), updated_at: String::new(), last_run_at: None,
    };

    let content = strmg::runner::strm::build_strm_content(&task, "/src/movie.mp4", "", "movie.mp4");
    assert_eq!(content, "/src/movie.mp4");
}

#[test]
fn test_strm_format_fileuri() {
    let task = strmg::models::Task {
        id: 1, name: "t".into(), source_path: "/src".into(), target_path: "/tgt".into(),
        cron: String::new(), max_concurrency: 5, download_extensions: "mp4".into(),
        download_subtitles: false, overwrite_existing: false, enabled: true,
        strm_format: "fileuri".into(), custom_url_prefix: String::new(),
        delete_orphaned: false, watch_enabled: false, detect_duplicates: false,
        created_at: String::new(), updated_at: String::new(), last_run_at: None,
    };

    let content = strmg::runner::strm::build_strm_content(&task, "/src/movie.mp4", "", "movie.mp4");
    assert_eq!(content, "file:///src/movie.mp4");
}

#[test]
fn test_strm_format_custom() {
    let task = strmg::models::Task {
        id: 1, name: "t".into(), source_path: "/src".into(), target_path: "/tgt".into(),
        cron: String::new(), max_concurrency: 5, download_extensions: "mp4".into(),
        download_subtitles: false, overwrite_existing: false, enabled: true,
        strm_format: "custom".into(), custom_url_prefix: "http://nas:8096/media".into(),
        delete_orphaned: false, watch_enabled: false, detect_duplicates: false,
        created_at: String::new(), updated_at: String::new(), last_run_at: None,
    };

    let content = strmg::runner::strm::build_strm_content(&task, "/src/sub/movie.mp4", "sub", "movie.mp4");
    assert_eq!(content, "http://nas:8096/media/sub/movie.mp4");
}

#[test]
fn test_build_extension_set() {
    let set = strmg::runner::build_extension_set("mp4,mkv,avi");
    assert!(set.contains("mp4"));
    assert!(set.contains("mkv"));
    assert!(set.contains("avi"));
    assert!(!set.contains("txt"));
}

#[test]
fn test_has_extension() {
    let set = strmg::runner::build_extension_set("mp4,mkv");
    assert!(strmg::runner::has_extension("movie.mp4", &set));
    assert!(strmg::runner::has_extension("movie.MKV", &set));
    assert!(!strmg::runner::has_extension("movie.txt", &set));
    assert!(!strmg::runner::has_extension("noext", &set));
}

#[tokio::test]
async fn test_walker_sends_files_to_channel() {
    let tmp = std::env::temp_dir().join(format!("strmg_walk_test_{}", std::process::id()));
    let _ = fs::remove_dir_all(&tmp);
    let src = tmp.join("source");
    fs::create_dir_all(src.join("sub1")).unwrap();
    fs::create_dir_all(src.join("sub2")).unwrap();
    fs::write(src.join("movie1.mp4"), b"fake").unwrap();
    fs::write(src.join("sub1/movie2.mkv"), b"fake").unwrap();
    fs::write(src.join("sub2/readme.txt"), b"skip").unwrap();
    fs::write(src.join("sub2/movie3.mp4"), b"fake").unwrap();

    let extensions = strmg::runner::build_extension_set("mp4,mkv");
    let subtitles = strmg::runner::build_extension_set("srt,ass");
    let (tx, mut rx) = mpsc::channel(256);

    let src_path = src.to_str().unwrap().to_string();
    tokio::spawn(async move {
        strmg::runner::walker::walk_files(tx, &src_path, &extensions, &subtitles, false).await;
    });

    let mut entries = Vec::new();
    while let Some(entry) = rx.recv().await {
        entries.push(entry);
    }

    assert_eq!(entries.len(), 3);
    let mut names: Vec<&str> = entries.iter().map(|e| e.file_name.as_str()).collect();
    names.sort();
    assert_eq!(names, vec!["movie1.mp4", "movie2.mkv", "movie3.mp4"]);

    let _ = fs::remove_dir_all(&tmp);
}

#[tokio::test]
async fn test_execute_task_generates_strm_files() {
    let tmp = std::env::temp_dir().join(format!("strmg_exec_test_{}", std::process::id()));
    let _ = fs::remove_dir_all(&tmp);
    let src = tmp.join("source");
    let tgt = tmp.join("target");
    fs::create_dir_all(&src).unwrap();
    fs::write(src.join("movie1.mp4"), b"fake content").unwrap();
    fs::write(src.join("movie2.mkv"), b"fake content").unwrap();

    let conn = rusqlite::Connection::open_in_memory().unwrap();
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();
    strmg::db::run_migrations(&conn).unwrap();

    let new = strmg::models::NewTask {
        name: "Test".into(),
        source_path: src.to_str().unwrap().into(),
        target_path: tgt.to_str().unwrap().into(),
        download_extensions: "mp4,mkv".into(),
        strm_format: "relative".into(),
        ..Default::default()
    };
    let task_id = strmg::db::tasks::insert(&conn, &new).unwrap();

    let run = strmg::models::Run {
        id: "test-run-1".into(),
        task_id,
        task_name: "Test".into(),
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

    let task = strmg::db::tasks::get_by_id(&conn, task_id).unwrap().unwrap();
    let conn = Arc::new(Mutex::new(conn));

    let stats = strmg::runner::execute_task(conn.clone(), &task, "test-run-1").await.unwrap();

    assert_eq!(stats.processed, 2);
    assert_eq!(stats.failure, 0);

    let strm1 = tgt.join("movie1.strm");
    let strm2 = tgt.join("movie2.strm");
    assert!(strm1.exists(), "movie1.strm should exist");
    assert!(strm2.exists(), "movie2.strm should exist");
    assert_eq!(fs::read_to_string(strm1).unwrap(), "movie1.mp4");
    assert_eq!(fs::read_to_string(strm2).unwrap(), "movie2.mkv");

    let _ = fs::remove_dir_all(&tmp);
}
