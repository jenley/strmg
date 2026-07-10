pub mod strm;
pub mod walker;

use std::collections::{HashMap, HashSet};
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
    hub: Option<Arc<crate::ws::WsHub>>,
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
    let duplicate = AtomicU64::new(0);
    let detect_dup = task.detect_duplicates;
    let seen_files: Arc<Mutex<HashMap<String, String>>> = Arc::new(Mutex::new(HashMap::new()));

    let (tx, mut rx) = mpsc::channel::<walker::FileEntry>(256);

    let source_path = task.source_path.clone();
    let target_path = task.target_path.clone();
    let strm_format = task.strm_format.clone();
    let custom_prefix = task.custom_url_prefix.clone();
    let overwrite = task.overwrite_existing;
    let include_subs = task.download_subtitles;

    let conn_clone = conn.clone();
    log_progress(&conn_clone, run_id, &format!("开始扫描: {}", task.source_path));

    if let Some(ref h) = hub {
        h.broadcast(crate::ws::RunMessage {
            run_id: run_id.to_string(),
            msg_type: "runStarted".into(),
            data: serde_json::json!({ "taskId": task.id, "taskName": task.name }),
        });
    }

    let task_clone = task.clone();
    let walker_handle = tokio::spawn(async move {
        walker::walk_files(tx, &task_clone.source_path, &extensions, &subtitles, task_clone.download_subtitles).await;
    });

    while let Some(entry) = rx.recv().await {
        let target_dir = if entry.relative_dir.is_empty() {
            target_path.clone()
        } else {
            format!("{}/{}", target_path, entry.relative_dir)
        };

        {
            let mut cache = mkdir_cache.write().unwrap();
            if !cache.contains(&target_dir) {
                if let Err(e) = std::fs::create_dir_all(&target_dir) {
                    log_progress(&conn_clone, run_id, &format!("目录创建失败 {}: {}", target_dir, e));
                    continue;
                }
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

        // Duplicate detection
        if detect_dup {
            let mut seen = seen_files.lock().unwrap();
            if let Some(first_path) = seen.get(&entry.file_name) {
                duplicate.fetch_add(1, Ordering::Relaxed);
                log_progress(&conn_clone, run_id, &format!(
                    "重复文件: {} (首次出现: {}, 当前: {})",
                    entry.file_name, first_path, entry.file_path
                ));
            } else {
                seen.insert(entry.file_name.clone(), entry.file_path.clone());
            }
        }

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

        let content = strm::build_strm_content(&strm_format, &custom_prefix, &source_path, &entry.relative_dir, &entry.file_name);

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

    log_progress(&conn_clone, run_id, "扫描完成");

    let stats = RunStats {
        processed: processed.load(Ordering::Relaxed),
        subtitle: subtitle_count.load(Ordering::Relaxed),
        skipped: skipped.load(Ordering::Relaxed),
        failure: failure.load(Ordering::Relaxed),
        duplicate: duplicate.load(Ordering::Relaxed),
    };

    if let Some(ref h) = hub {
        h.broadcast(crate::ws::RunMessage {
            run_id: run_id.to_string(),
            msg_type: "runCompleted".into(),
            data: serde_json::json!({
                "taskId": task.id,
                "processed": stats.processed,
                "subtitle": stats.subtitle,
                "skipped": stats.skipped,
                "failure": stats.failure,
                "duplicate": stats.duplicate,
            }),
        });
    }

    Ok(stats)
}

fn log_progress(conn: &Arc<Mutex<Connection>>, run_id: &str, message: &str) {
    let conn = conn.lock().unwrap();
    let _ = crate::db::runs::append_log(&conn, run_id, message);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn build_extension_set_basic() {
        let ext = build_extension_set("mp4,mkv,avi");
        assert!(ext.contains("mp4"));
        assert!(ext.contains("mkv"));
        assert!(ext.contains("avi"));
        assert_eq!(ext.len(), 3);
    }

    #[test]
    fn build_extension_set_with_spaces() {
        let ext = build_extension_set("mp4, mkv , avi");
        assert!(ext.contains("mp4"));
        assert!(ext.contains("mkv"));
        assert!(ext.contains("avi"));
    }

    #[test]
    fn build_extension_set_with_dots() {
        let ext = build_extension_set(".mp4,.mkv");
        assert!(ext.contains("mp4"));
        assert!(ext.contains("mkv"));
    }

    #[test]
    fn build_extension_set_case_normalization() {
        let ext = build_extension_set("MP4,Mkv");
        assert!(ext.contains("mp4"));
        assert!(ext.contains("mkv"));
    }

    #[test]
    fn build_extension_set_empty() {
        let ext = build_extension_set("");
        assert!(ext.is_empty());
    }

    #[test]
    fn has_extension_match() {
        let ext = build_extension_set("mp4,mkv");
        assert!(has_extension("movie.mp4", &ext));
        assert!(has_extension("movie.mkv", &ext));
    }

    #[test]
    fn has_extension_no_match() {
        let ext = build_extension_set("mp4,mkv");
        assert!(!has_extension("movie.avi", &ext));
        assert!(!has_extension("movie.txt", &ext));
    }

    #[test]
    fn has_extension_case_insensitive() {
        let ext = build_extension_set("mp4");
        assert!(has_extension("movie.MP4", &ext));
        assert!(has_extension("movie.Mp4", &ext));
    }

    #[test]
    fn has_extension_no_dot() {
        let ext = build_extension_set("mp4");
        assert!(!has_extension("movie", &ext));
    }

    #[test]
    fn has_extension_hidden_file() {
        let ext = build_extension_set("mp4");
        // ".mp4" is technically a file with extension "mp4" (no basename).
        // Hidden file filtering is done by the walker, not has_extension.
        assert!(has_extension(".mp4", &ext));
        assert!(has_extension(".hidden.mp4", &ext));
    }

    #[test]
    fn has_extension_multiple_dots() {
        let ext = build_extension_set("mp4");
        assert!(has_extension("movie.1080p.mp4", &ext));
    }
}
