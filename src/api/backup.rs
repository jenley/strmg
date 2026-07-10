use axum::{Router, Json, extract::{State, Multipart}, http::StatusCode};
use serde_json::{json, Value};

use super::AppState;
use crate::db;
use crate::models::NewTask;

pub fn routes(state: AppState) -> Router {
    Router::new()
        .route("/export", axum::routing::get(export_backup))
        .route("/import", axum::routing::post(import_backup))
        .with_state(state)
}

async fn export_backup(
    State(state): State<AppState>,
) -> Result<Json<Value>, StatusCode> {
    let conn = state.lock().unwrap();

    let tasks = db::tasks::list(&conn).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

    // Load settings
    let mut settings = serde_json::Map::new();
    let mut stmt = conn.prepare("SELECT key, value FROM settings").map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let rows = stmt.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    }).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    for row in rows.flatten() {
        // Skip sensitive fields
        if row.0 != "session_token_hash" && row.0 != "admin_password_hash" {
            settings.insert(row.0, Value::String(row.1));
        }
    }

    Ok(Json(json!({
        "version": 1,
        "tasks": tasks,
        "settings": settings,
    })))
}

async fn import_backup(
    State(state): State<AppState>,
    mut multipart: Multipart,
) -> Result<Json<Value>, StatusCode> {
    // Extract JSON file from multipart form
    let mut json_bytes: Option<Vec<u8>> = None;
    while let Some(field) = multipart.next_field().await.map_err(|_| StatusCode::BAD_REQUEST)? {
        if field.name() == Some("file") {
            json_bytes = Some(field.bytes().await.map_err(|_| StatusCode::BAD_REQUEST)?.to_vec());
            break;
        }
    }

    let bytes = json_bytes.ok_or(StatusCode::BAD_REQUEST)?;
    let backup: Value = serde_json::from_slice(&bytes).map_err(|_| StatusCode::BAD_REQUEST)?;

    let version = backup.get("version").and_then(|v| v.as_i64()).unwrap_or(0);
    if version != 1 {
        return Err(StatusCode::BAD_REQUEST);
    }

    let conn = state.lock().unwrap();

    // Clear existing tasks (cascade deletes runs and run_logs)
    conn.execute("DELETE FROM tasks", []).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

    // Import tasks
    let tasks = backup.get("tasks").and_then(|v| v.as_array()).ok_or(StatusCode::BAD_REQUEST)?;
    let mut imported = 0i64;
    for task_val in tasks {
        let name = task_val.get("name").and_then(|v| v.as_str()).unwrap_or("");
        let source_path = task_val.get("sourcePath").and_then(|v| v.as_str())
            .or_else(|| task_val.get("source_path").and_then(|v| v.as_str())).unwrap_or("");
        let target_path = task_val.get("targetPath").and_then(|v| v.as_str())
            .or_else(|| task_val.get("target_path").and_then(|v| v.as_str())).unwrap_or("");
        if name.is_empty() || source_path.is_empty() || target_path.is_empty() {
            continue;
        }

        let new_task = NewTask {
            name: name.to_string(),
            source_path: source_path.to_string(),
            target_path: target_path.to_string(),
            cron: task_val.get("cron").and_then(|v| v.as_str()).unwrap_or("").to_string(),
            max_concurrency: task_val.get("maxConcurrency").and_then(|v| v.as_i64())
                .or_else(|| task_val.get("max_concurrency").and_then(|v| v.as_i64()))
                .unwrap_or(5),
            download_extensions: task_val.get("downloadExtensions").and_then(|v| v.as_str())
                .or_else(|| task_val.get("download_extensions").and_then(|v| v.as_str()))
                .unwrap_or("mp4,mkv").to_string(),
            download_subtitles: task_val.get("downloadSubtitles").and_then(|v| v.as_bool())
                .or_else(|| task_val.get("download_subtitles").and_then(|v| v.as_bool()))
                .unwrap_or(false),
            overwrite_existing: task_val.get("overwriteExisting").and_then(|v| v.as_bool())
                .or_else(|| task_val.get("overwrite_existing").and_then(|v| v.as_bool()))
                .unwrap_or(false),
            enabled: task_val.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true),
            strm_format: task_val.get("strmFormat").and_then(|v| v.as_str())
                .or_else(|| task_val.get("strm_format").and_then(|v| v.as_str()))
                .unwrap_or("relative").to_string(),
            custom_url_prefix: task_val.get("customUrlPrefix").and_then(|v| v.as_str())
                .or_else(|| task_val.get("custom_url_prefix").and_then(|v| v.as_str()))
                .unwrap_or("").to_string(),
            delete_orphaned: task_val.get("deleteOrphaned").and_then(|v| v.as_bool())
                .or_else(|| task_val.get("delete_orphaned").and_then(|v| v.as_bool()))
                .unwrap_or(false),
            watch_enabled: task_val.get("watchEnabled").and_then(|v| v.as_bool())
                .or_else(|| task_val.get("watch_enabled").and_then(|v| v.as_bool()))
                .unwrap_or(false),
            detect_duplicates: task_val.get("detectDuplicates").and_then(|v| v.as_bool())
                .or_else(|| task_val.get("detect_duplicates").and_then(|v| v.as_bool()))
                .unwrap_or(false),
        };

        if db::tasks::insert(&conn, &new_task).is_ok() {
            imported += 1;
        }
    }

    // Import settings (skip sensitive fields)
    if let Some(settings) = backup.get("settings").and_then(|v| v.as_object()) {
        for (key, value) in settings {
            if key == "session_token_hash" || key == "admin_password_hash" {
                continue;
            }
            if let Some(val_str) = value.as_str() {
                let _ = conn.execute(
                    "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = ?2",
                    [key, val_str],
                );
            }
        }
    }

    Ok(Json(json!({ "restoredTasks": imported })))
}
