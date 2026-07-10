use crate::log_msg;
use axum::{Router, body::Bytes, extract::State, http::StatusCode};
use serde_json::Value;
use std::sync::{Arc, Mutex};
use std::io::Write;
use rusqlite::Connection;

use crate::db;
use crate::watcher;

const MAX_WEBHOOK_CACHE: usize = 20;

pub fn routes(state: Arc<Mutex<Connection>>) -> Router {
    Router::new()
        .route("/clouddrive2", axum::routing::post(clouddrive2_notify))
        .with_state(state)
}

/// Save raw webhook body to cache directory, auto-clean oldest when exceeding MAX_WEBHOOK_CACHE.
fn save_webhook_cache(body: &[u8], log_dir: &str) {
    let cache_dir = format!("{}/webhook_cache", log_dir);
    if std::fs::create_dir_all(&cache_dir).is_err() { return; }

    let now = chrono::Local::now();
    let ts = now.format("%Y%m%d_%H%M%S_%3f").to_string();
    let path = format!("{}/{}.json", cache_dir, ts);

    if let Ok(mut f) = std::fs::File::create(&path) {
        let _ = f.write_all(body);
    }

    // Clean up: keep only MAX_WEBHOOK_CACHE newest files
    if let Ok(entries) = std::fs::read_dir(&cache_dir) {
        let mut files: Vec<_> = entries
            .filter_map(|e| e.ok())
            .filter(|e| e.path().extension().map(|x| x == "json").unwrap_or(false))
            .collect();
        if files.len() > MAX_WEBHOOK_CACHE {
            files.sort_by(|a, b| a.file_name().cmp(&b.file_name()));
            let to_remove = files.len() - MAX_WEBHOOK_CACHE;
            for entry in files.iter().take(to_remove) {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }
}

/// Parse is_dir field: handles both string "true"/"false" and boolean true/false.
fn parse_is_dir(val: &Value) -> bool {
    match val {
        Value::Bool(b) => *b,
        Value::String(s) => s == "true",
        _ => false,
    }
}

/// Normalize path: strip trailing slash for consistent comparison.
fn normalize_path(p: &str) -> &str {
    p.trim_end_matches('/')
}

/// Check if a file path is under any of the watched directories.
/// Also tries mapping CloudDrive2 internal paths (e.g. /115/...) to mount points (e.g. /CloudNAS/115/...).
fn matches_watched_paths(file_path: &str, watched_paths: &[String]) -> bool {
    let norm_file = normalize_path(file_path);
    watched_paths.iter().any(|wp| {
        let norm_wp = normalize_path(wp);
        // Direct match
        if path_is_under(norm_file, norm_wp) {
            return true;
        }
        // Try mapping: strip mount prefix from watched path to match CloudDrive2 internal path
        // e.g. /CloudNAS/115/xxx -> /115/xxx
        if let Some(internal) = norm_wp.strip_prefix("/CloudNAS") {
            if path_is_under(norm_file, normalize_path(internal)) {
                return true;
            }
        }
        false
    })
}

/// Check if child path is under parent path.
fn path_is_under(child: &str, parent: &str) -> bool {
    child.starts_with(parent) && (
        child.len() == parent.len() ||
        child.as_bytes().get(parent.len()) == Some(&b'/')
    )
}

/// Map CloudDrive2 internal path to actual mount path.
/// e.g. /115/xxx -> /CloudNAS/115/xxx
fn map_to_mount_path(path: &str, mappings: &[(String, String)]) -> String {
    for (source, mount) in mappings {
        if path == source || path.starts_with(&format!("{}/", source)) {
            return path.replacen(source, mount, 1);
        }
    }
    // Default: try adding /CloudNAS prefix
    if !path.starts_with("/CloudNAS") {
        return format!("/CloudNAS{}", path);
    }
    path.to_string()
}

/// Receive CloudDrive2 file system watcher webhook notifications.
/// Accepts any Content-Type (CloudDrive2 may not send application/json).
async fn clouddrive2_notify(
    State(conn): State<Arc<Mutex<Connection>>>,
    body: Bytes,
) -> StatusCode {
    // CloudDrive2 sends empty POST for health checks
    if body.is_empty() {
        return StatusCode::OK;
    }

    // Get settings for cache storage
    let (log_dir, cache_enabled) = {
        let c = conn.lock().unwrap();
        let log_dir = c.query_row("SELECT value FROM settings WHERE key = 'log_dir'", [], |row| row.get::<_, String>(0))
            .unwrap_or_else(|_| "/app/data/logs".to_string());
        let cache_enabled = c.query_row("SELECT value FROM settings WHERE key = 'webhook_cache_enabled'", [], |row| row.get::<_, String>(0))
            .map(|v| v == "true" || v == "1")
            .unwrap_or(false);
        (log_dir, cache_enabled)
    };

    // Save raw payload to cache if enabled
    if cache_enabled {
        save_webhook_cache(&body, &log_dir);
    }

    let body: Value = match serde_json::from_slice(&body) {
        Ok(v) => v,
        Err(e) => {
            log_msg!("webhook JSON解析失败: {}", e);
            return StatusCode::BAD_REQUEST;
        }
    };

    let data = match body.get("data").and_then(|d| d.as_array()) {
        Some(arr) => arr,
        None => {
            log_msg!("webhook缺少data字段");
            return StatusCode::BAD_REQUEST;
        }
    };

    // Get watched source paths for quick filtering
    let watched_paths: Vec<String> = {
        let c = conn.lock().unwrap();
        db::tasks::list(&c).unwrap_or_default()
            .into_iter()
            .filter(|t| t.enabled && t.watch_enabled)
            .map(|t| t.source_path.clone())
            .collect()
    };

    if watched_paths.is_empty() {
        return StatusCode::OK;
    }

    // Build mount mapping from task source paths.
    // CloudDrive2 sends internal paths (e.g. /115/xxx), tasks use mount paths (e.g. /CloudNAS/115/xxx).
    // We detect the mapping by finding common suffix between watched paths and known patterns.
    let mount_mappings: Vec<(String, String)> = {
        let mut mappings = Vec::new();
        for wp in &watched_paths {
            // Try to extract mount mapping: /CloudNAS/115/... -> /115/...
            if let Some(rest) = wp.strip_prefix("/CloudNAS/") {
                if let Some(slash_pos) = rest.find('/') {
                    let mount_id = &rest[..slash_pos];
                    let source = format!("/{}", mount_id);
                    let mount = format!("/CloudNAS/{}", mount_id);
                    if !mappings.iter().any(|(s, _)| s == &source) {
                        mappings.push((source, mount));
                    }
                }
            }
        }
        mappings
    };

    for item in data {
        let action = match item.get("action").and_then(|v| v.as_str()) {
            Some(a) => a,
            None => continue,
        };

        let is_dir = item.get("is_dir").map(parse_is_dir).unwrap_or(false);
        if is_dir { continue; }

        let source_file = match item.get("source_file").and_then(|v| v.as_str()) {
            Some(f) => f,
            None => continue,
        };

        let dest_file = item.get("destination_file").and_then(|v| v.as_str()).unwrap_or("");

        // For rename/move: check if source OR destination matches watched paths
        // For create/delete: check if source matches
        let source_matches = matches_watched_paths(source_file, &watched_paths);
        let dest_matches = !dest_file.is_empty() && matches_watched_paths(dest_file, &watched_paths);

        if !source_matches && !dest_matches {
            continue;
        }

        // Map CloudDrive2 internal path to actual mount path
        let mapped_source = map_to_mount_path(source_file, &mount_mappings);
        let source_path = std::path::PathBuf::from(&mapped_source);

        match action {
            "create" => {
                log_msg!("云盘新增: {}", mapped_source);
                watcher::handle_single_create(&conn, &source_path);
            }
            "delete" => {
                log_msg!("云盘删除: {}", mapped_source);
                watcher::handle_single_remove(&conn, &source_path);
            }
            "rename" | "move" => {
                if dest_file.is_empty() { continue; }
                let mapped_dest = map_to_mount_path(dest_file, &mount_mappings);
                log_msg!("云盘重命名: {} → {}", mapped_source, mapped_dest);
                let dest_path = std::path::PathBuf::from(&mapped_dest);
                // If source is in watched dir, remove old .strm
                if source_matches {
                    watcher::handle_single_remove(&conn, &source_path);
                }
                // If destination is in watched dir, create new .strm
                if dest_matches {
                    watcher::handle_single_create(&conn, &dest_path);
                }
            }
            _ => {}
        }
    }

    StatusCode::OK
}
