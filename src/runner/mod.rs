pub mod strm;
pub mod walker;
pub mod dedup;

use std::collections::HashSet;
use std::sync::{Arc, Mutex, atomic::{AtomicU64, Ordering}};
use rusqlite::Connection;
use tokio::sync::mpsc;
use crate::models::{Task, RunStats};

pub fn build_extension_set(value: &str) -> HashSet<String> {
    value
        .split(',')
        .map(|e| e.trim().to_lowercase().trim_start_matches('.').to_string())
        .filter(|e| !e.is_empty())
        .collect()
}

pub fn has_extension(file_name: &str, extensions: &HashSet<String>) -> bool {
    let ext = file_name
        .rfind('.')
        .map(|i| &file_name[i + 1..])
        .unwrap_or("");
    extensions.contains(&ext.to_lowercase())
}

pub async fn execute_task(
    conn: Arc<Mutex<Connection>>,
    task: &Task,
    run_id: &str,
) -> Result<RunStats, Box<dyn std::error::Error + Send + Sync>> {
    let extensions = build_extension_set(&task.download_extensions);
    let subtitles = build_extension_set("srt,ass,ssa,sub,idx");
    let mkdir_cache: std::sync::RwLock<HashSet<String>> = std::sync::RwLock::new(HashSet::new());

    std::fs::create_dir_all(&task.target_path)?;
    mkdir_cache.write().unwrap().insert(task.target_path.clone());

    let processed = AtomicU64::new(0);
    let subtitle_count = AtomicU64::new(0);
    let skipped = AtomicU64::new(0);
    let failure = AtomicU64::new(0);

    let (tx, mut rx) = mpsc::channel::<walker::FileEntry>(256);

    let task_clone = task.clone();
    let ext_clone = extensions.clone();
    let sub_clone = subtitles.clone();
    let walker_handle = tokio::spawn(async move {
        walker::walk_files(tx, &task_clone.source_path, &ext_clone, &sub_clone, task_clone.download_subtitles).await;
    });

    let conn_clone = conn.clone();
    let task_id = task.id;
    let target_path = task.target_path.clone();
    let strm_format = task.strm_format.clone();
    let custom_prefix = task.custom_url_prefix.clone();
    let overwrite = task.overwrite_existing;
    let include_subs = task.download_subtitles;

    while let Some(entry) = rx.recv().await {
        let target_dir = if entry.relative_dir.is_empty() {
            target_path.clone()
        } else {
            format!("{}/{}", target_path, entry.relative_dir)
        };

        {
            let mut cache = mkdir_cache.write().unwrap();
            if !cache.contains(&target_dir) {
                let _ = std::fs::create_dir_all(&target_dir);
                cache.insert(target_dir.clone());
            }
        }

        if entry.is_subtitle && include_subs {
            let target_file = format!("{}/{}", target_dir, entry.file_name);
            if !overwrite && std::path::Path::new(&target_file).exists() {
                skipped.fetch_add(1, Ordering::Relaxed);
                continue;
            }
            match std::fs::copy(&entry.file_path, &target_file) {
                Ok(_) => {
                    subtitle_count.fetch_add(1, Ordering::Relaxed);
                    log_progress(&conn_clone, run_id, &format!("{} 字幕复制", entry.file_name));
                }
                Err(e) => {
                    failure.fetch_add(1, Ordering::Relaxed);
                    log_progress(&conn_clone, run_id, &format!("字幕复制失败 {}: {}", entry.file_name, e));
                }
            }
            continue;
        }

        if !entry.is_media { continue; }

        let strm_name = entry.file_name.rfind('.')
            .map(|i| format!("{}.strm", &entry.file_name[..i]))
            .unwrap_or_else(|| format!("{}.strm", entry.file_name));
        let strm_path = format!("{}/{}", target_dir, strm_name);

        if !overwrite {
            if let (Ok(strm_meta), Ok(src_meta)) = (
                std::fs::metadata(&strm_path),
                std::fs::metadata(&entry.file_path),
            ) {
                if strm_meta.modified().ok() >= src_meta.modified().ok() {
                    skipped.fetch_add(1, Ordering::Relaxed);
                    continue;
                }
            }
        }

        let task_ref = Task {
            id: task_id,
            name: String::new(),
            source_path: String::new(),
            target_path: String::new(),
            cron: String::new(),
            max_concurrency: 0,
            download_extensions: String::new(),
            download_subtitles: false,
            overwrite_existing: false,
            enabled: true,
            strm_format: strm_format.clone(),
            custom_url_prefix: custom_prefix.clone(),
            delete_orphaned: false,
            watch_enabled: false,
            detect_duplicates: false,
            created_at: String::new(),
            updated_at: String::new(),
            last_run_at: None,
        };
        let content = strm::build_strm_content(&task_ref, &entry.file_path, &entry.relative_dir, &entry.file_name);

        match std::fs::write(&strm_path, &content) {
            Ok(_) => {
                processed.fetch_add(1, Ordering::Relaxed);
                log_progress(&conn_clone, run_id, &format!("{} 创建成功", strm_name));
            }
            Err(e) => {
                failure.fetch_add(1, Ordering::Relaxed);
                log_progress(&conn_clone, run_id, &format!("创建失败 {}: {}", strm_name, e));
            }
        }
    }

    walker_handle.await?;

    Ok(RunStats {
        processed: processed.load(Ordering::Relaxed),
        subtitle: subtitle_count.load(Ordering::Relaxed),
        skipped: skipped.load(Ordering::Relaxed),
        failure: failure.load(Ordering::Relaxed),
    })
}

fn log_progress(conn: &Arc<Mutex<Connection>>, run_id: &str, message: &str) {
    let conn = conn.lock().unwrap();
    let _ = crate::db::runs::append_log(&conn, run_id, message);
}
