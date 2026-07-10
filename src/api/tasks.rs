use crate::log_msg;
use axum::{Router, Json, extract::{Path, State}, http::StatusCode};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;

use super::AppState;
use crate::db;
use crate::models::NewTask;
use crate::watcher::WatchManager;
use crate::ws::WsHub;

pub type TasksState = (AppState, Arc<WsHub>, Arc<WatchManager>);

pub fn routes(state: AppState, hub: Arc<WsHub>, watcher: Arc<WatchManager>) -> Router {
    Router::new()
        .route("/", axum::routing::get(list_tasks).post(create_task))
        .route("/{id}", axum::routing::get(get_task).put(update_task).delete(delete_task))
        .route("/{id}/trigger", axum::routing::post(trigger_task))
        .with_state((state, hub, watcher))
}

async fn list_tasks(State((state, _hub, _watcher)): State<TasksState>) -> Result<Json<Value>, StatusCode> {
    let conn = state.lock().unwrap();
    let tasks = db::tasks::list(&conn).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    Ok(Json(json!(tasks)))
}

async fn get_task(
    State((state, _hub, _watcher)): State<TasksState>,
    Path(id): Path<i64>,
) -> Result<Json<Value>, StatusCode> {
    let conn = state.lock().unwrap();
    match db::tasks::get_by_id(&conn, id) {
        Ok(Some(task)) => Ok(Json(json!(task))),
        Ok(None) => Err(StatusCode::NOT_FOUND),
        Err(_e) => Err(StatusCode::INTERNAL_SERVER_ERROR),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateTaskBody {
    name: String,
    source_path: String,
    target_path: String,
    #[serde(default)]
    cron: String,
    #[serde(default = "default_concurrency")]
    max_concurrency: i64,
    #[serde(default = "default_extensions")]
    download_extensions: String,
    #[serde(default)]
    download_subtitles: bool,
    #[serde(default)]
    overwrite_existing: bool,
    #[serde(default = "default_true")]
    enabled: bool,
    #[serde(default = "default_format")]
    strm_format: String,
    #[serde(default)]
    custom_url_prefix: String,
    #[serde(default)]
    delete_orphaned: bool,
    #[serde(default)]
    watch_enabled: bool,
    #[serde(default)]
    detect_duplicates: bool,
}

fn default_concurrency() -> i64 { 5 }
fn default_extensions() -> String { crate::models::DEFAULT_EXTENSIONS.into() }
fn default_true() -> bool { true }
fn default_format() -> String { crate::models::DEFAULT_FORMAT.into() }

async fn create_task(
    State((state, _hub, watcher)): State<TasksState>,
    Json(body): Json<CreateTaskBody>,
) -> Result<(StatusCode, Json<Value>), StatusCode> {
    let new = NewTask {
        name: body.name,
        source_path: body.source_path,
        target_path: body.target_path,
        cron: body.cron,
        max_concurrency: body.max_concurrency,
        download_extensions: body.download_extensions,
        download_subtitles: body.download_subtitles,
        overwrite_existing: body.overwrite_existing,
        enabled: body.enabled,
        strm_format: body.strm_format,
        custom_url_prefix: body.custom_url_prefix,
        delete_orphaned: body.delete_orphaned,
        watch_enabled: body.watch_enabled,
        detect_duplicates: body.detect_duplicates,
    };
    let should_watch = new.enabled && new.watch_enabled;
    let source_path = new.source_path.clone();

    let task = {
        let conn = state.lock().unwrap();
        let id = db::tasks::insert(&conn, &new).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
        db::tasks::get_by_id(&conn, id)
            .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
            .ok_or(StatusCode::INTERNAL_SERVER_ERROR)?
    }; // conn lock dropped here

    if should_watch {
        watcher.add_watch(&source_path);
    }

    Ok((StatusCode::CREATED, Json(json!(task))))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateTaskBody {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    source_path: Option<String>,
    #[serde(default)]
    target_path: Option<String>,
    #[serde(default)]
    cron: Option<String>,
    #[serde(default)]
    max_concurrency: Option<i64>,
    #[serde(default)]
    download_extensions: Option<String>,
    #[serde(default)]
    download_subtitles: Option<bool>,
    #[serde(default)]
    overwrite_existing: Option<bool>,
    #[serde(default)]
    enabled: Option<bool>,
    #[serde(default)]
    strm_format: Option<String>,
    #[serde(default)]
    custom_url_prefix: Option<String>,
    #[serde(default)]
    delete_orphaned: Option<bool>,
    #[serde(default)]
    watch_enabled: Option<bool>,
    #[serde(default)]
    detect_duplicates: Option<bool>,
}

async fn update_task(
    State((state, _hub, watcher)): State<TasksState>,
    Path(id): Path<i64>,
    Json(body): Json<UpdateTaskBody>,
) -> Result<Json<Value>, StatusCode> {
    let (task, old_source_path, old_watched, new_source_path, new_watched) = {
        let conn = state.lock().unwrap();
        let existing = db::tasks::get_by_id(&conn, id)
            .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
            .ok_or(StatusCode::NOT_FOUND)?;

        let old_source_path = existing.source_path.clone();
        let old_watched = existing.enabled && existing.watch_enabled;

        let updated = NewTask {
            name: body.name.unwrap_or(existing.name),
            source_path: body.source_path.unwrap_or(existing.source_path),
            target_path: body.target_path.unwrap_or(existing.target_path),
            cron: body.cron.unwrap_or(existing.cron),
            max_concurrency: body.max_concurrency.unwrap_or(existing.max_concurrency),
            download_extensions: body.download_extensions.unwrap_or(existing.download_extensions),
            download_subtitles: body.download_subtitles.unwrap_or(existing.download_subtitles),
            overwrite_existing: body.overwrite_existing.unwrap_or(existing.overwrite_existing),
            enabled: body.enabled.unwrap_or(existing.enabled),
            strm_format: body.strm_format.unwrap_or(existing.strm_format),
            custom_url_prefix: body.custom_url_prefix.unwrap_or(existing.custom_url_prefix),
            delete_orphaned: body.delete_orphaned.unwrap_or(existing.delete_orphaned),
            watch_enabled: body.watch_enabled.unwrap_or(existing.watch_enabled),
            detect_duplicates: body.detect_duplicates.unwrap_or(existing.detect_duplicates),
        };

        let new_watched = updated.enabled && updated.watch_enabled;
        let new_source_path = updated.source_path.clone();

        db::tasks::update(&conn, id, &updated).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
        let task = db::tasks::get_by_id(&conn, id)
            .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
            .ok_or(StatusCode::NOT_FOUND)?;

        (task, old_source_path, old_watched, new_source_path, new_watched)
    }; // conn lock dropped here

    // Update watch registrations based on what changed
    if old_watched && !new_watched {
        watcher.remove_watch(&old_source_path);
    } else if !old_watched && new_watched {
        watcher.add_watch(&new_source_path);
    } else if old_watched && new_watched && old_source_path != new_source_path {
        watcher.remove_watch(&old_source_path);
        watcher.add_watch(&new_source_path);
    }

    Ok(Json(json!(task)))
}

async fn delete_task(
    State((state, _hub, watcher)): State<TasksState>,
    Path(id): Path<i64>,
) -> Result<StatusCode, StatusCode> {
    let (was_watched, source_path) = {
        let conn = state.lock().unwrap();
        let task = db::tasks::get_by_id(&conn, id)
            .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
            .ok_or(StatusCode::NOT_FOUND)?;
        let was_watched = task.enabled && task.watch_enabled;
        let source_path = task.source_path.clone();
        db::tasks::delete(&conn, id).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
        (was_watched, source_path)
    }; // conn lock dropped here

    if was_watched {
        watcher.remove_watch(&source_path);
    }

    Ok(StatusCode::NO_CONTENT)
}

async fn trigger_task(
    State((state, hub, _watcher)): State<TasksState>,
    Path(id): Path<i64>,
) -> Result<Json<Value>, StatusCode> {
    // Get task info and create run record
    let (task, run_id) = {
        let conn = state.lock().unwrap();
        let task = db::tasks::get_by_id(&conn, id)
            .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
            .ok_or(StatusCode::NOT_FOUND)?;

        if !task.enabled {
            return Err(StatusCode::CONFLICT);
        }

        let run_id = format!("{}-{}-api", task.id, db::chrono_now());
        let run = crate::models::Run {
            id: run_id.clone(),
            task_id: task.id,
            task_name: task.name.clone(),
            trigger_type: "manual".into(),
            started_at: db::chrono_now(),
            completed_at: None,
            status: "running".into(),
            message: "手动触发".into(),
            processed_count: 0,
            subtitle_count: 0,
            skipped_count: 0,
            failure_count: 0,
            duplicate_count: 0,
        };
        db::runs::create(&conn, &run).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
        (task, run_id)
    }; // lock dropped here

    // Spawn task execution in background using the Arc<Mutex<Connection>> from state
    let state_clone = state.clone();
    let task_clone = task.clone();
    let run_id_clone = run_id.clone();
    let hub_clone = hub.clone();
    tokio::spawn(async move {
        let stats = crate::runner::execute_task(state_clone.clone(), &task_clone, &run_id_clone, Some(hub_clone)).await;
        let c = state_clone.lock().unwrap();
        match stats {
            Ok(s) => {
                let status = if s.failure > 0 { "error" } else { "success" };
                let dup_msg = if s.duplicate > 0 { format!(", 重复 {}", s.duplicate) } else { String::new() };
                let msg = format!("完成: 生成 {}, 字幕 {}, 跳过 {}, 失败 {}{}", s.processed, s.subtitle, s.skipped, s.failure, dup_msg);
                if let Err(e) = db::runs::update(&c, &run_id_clone, db::runs::RunPatch {
                    status: Some(status.into()),
                    message: Some(msg),
                    completed_at: Some(db::chrono_now()),
                    processed_count: Some(s.processed as i64),
                    subtitle_count: Some(s.subtitle as i64),
                    skipped_count: Some(s.skipped as i64),
                    failure_count: Some(s.failure as i64),
                    duplicate_count: Some(s.duplicate as i64),
                }) {
                    log_msg!("运行记录更新失败: {}", e);
                }
                if let Err(e) = db::tasks::update_last_run(&c, task_clone.id, &db::chrono_now()) {
                    log_msg!("最后运行时间更新失败: {}", e);
                }
            }
            Err(e) => {
                if let Err(e2) = db::runs::update(&c, &run_id_clone, db::runs::RunPatch {
                    status: Some("error".into()),
                    message: Some(format!("执行失败: {}", e)),
                    completed_at: Some(db::chrono_now()),
                    ..Default::default()
                }) {
                    log_msg!("运行记录更新失败: {}", e2);
                }
            }
        }
        // Clean up old runs and logs regardless of success/failure
        let max_history = db::get_max_run_history(&c);
        let _ = db::runs::cleanup_old_runs(&c, max_history);
        db::cleanup_old_logs(&c);
    });

    Ok(Json(json!({ "runId": run_id, "status": "running" })))
}
