use axum::{Router, Json, extract::{Path, State, Query}, http::StatusCode};
use serde::Deserialize;
use serde_json::{json, Value};

use super::AppState;
use crate::db;

pub fn routes(state: AppState) -> Router {
    Router::new()
        .route("/", axum::routing::get(list_runs))
        .route("/clear", axum::routing::post(clear_runs))
        .route("/{id}", axum::routing::get(get_run).delete(delete_run))
        .with_state(state)
}

#[derive(Deserialize)]
struct ListParams {
    #[serde(default)]
    task_id: Option<i64>,
    #[serde(default)]
    status: Option<String>,
    #[serde(default = "default_limit")]
    limit: i64,
    #[serde(default)]
    offset: i64,
}

fn default_limit() -> i64 { 20 }

async fn list_runs(
    State(state): State<AppState>,
    Query(params): Query<ListParams>,
) -> Result<Json<Value>, StatusCode> {
    let conn = state.lock().unwrap();
    let mut sql = String::from("SELECT * FROM runs WHERE 1=1");
    let mut param_values: Vec<Box<dyn rusqlite::types::ToSql>> = Vec::new();

    if let Some(tid) = params.task_id {
        sql.push_str(" AND task_id = ?");
        param_values.push(Box::new(tid));
    }
    if let Some(ref status) = params.status {
        sql.push_str(" AND status = ?");
        param_values.push(Box::new(status.clone()));
    }

    // Count
    let count_sql = sql.replace("SELECT *", "SELECT COUNT(*)");
    let total: i64 = {
        let param_refs: Vec<&dyn rusqlite::types::ToSql> = param_values.iter().map(|v| v.as_ref()).collect();
        conn.query_row(&count_sql, param_refs.as_slice(), |r| r.get(0)).unwrap_or(0)
    };

    sql.push_str(" ORDER BY started_at DESC LIMIT ? OFFSET ?");
    param_values.push(Box::new(params.limit));
    param_values.push(Box::new(params.offset));

    let param_refs: Vec<&dyn rusqlite::types::ToSql> = param_values.iter().map(|v| v.as_ref()).collect();
    let mut stmt = conn.prepare(&sql).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let runs: Vec<Value> = stmt.query_map(param_refs.as_slice(), |row| {
        Ok(serde_json::json!({
            "id": row.get::<_, String>(0)?,
            "taskId": row.get::<_, i64>(1)?,
            "taskName": row.get::<_, String>(2)?,
            "triggerType": row.get::<_, String>(3)?,
            "startedAt": row.get::<_, String>(4)?,
            "completedAt": row.get::<_, Option<String>>(5)?,
            "status": row.get::<_, String>(6)?,
            "message": row.get::<_, String>(7)?,
            "processedCount": row.get::<_, i64>(8)?,
            "subtitleCount": row.get::<_, i64>(9)?,
            "skippedCount": row.get::<_, i64>(10)?,
            "failureCount": row.get::<_, i64>(11)?,
            "duplicateCount": row.get::<_, i64>(12)?
        }))
    }).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?.filter_map(|r| r.ok()).collect();

    let has_more = params.offset + params.limit < total;
    Ok(Json(json!({ "items": runs, "total": total, "limit": params.limit, "offset": params.offset, "hasMore": has_more })))
}

async fn get_run(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, StatusCode> {
    let conn = state.lock().unwrap();
    match db::runs::get_by_id(&conn, &id) {
        Ok(Some(run)) => {
            let logs = db::runs::load_logs(&conn, &id).unwrap_or_default();
            Ok(Json(json!({
                "id": run.id,
                "taskId": run.task_id,
                "taskName": run.task_name,
                "triggerType": run.trigger_type,
                "startedAt": run.started_at,
                "completedAt": run.completed_at,
                "status": run.status,
                "message": run.message,
                "processedCount": run.processed_count,
                "subtitleCount": run.subtitle_count,
                "skippedCount": run.skipped_count,
                "failureCount": run.failure_count,
                "duplicateCount": run.duplicate_count,
                "details": logs
            })))
        }
        Ok(None) => Err(StatusCode::NOT_FOUND),
        Err(_) => Err(StatusCode::INTERNAL_SERVER_ERROR),
    }
}

async fn delete_run(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, StatusCode> {
    let conn = state.lock().unwrap();
    // Check if running
    if let Ok(Some(run)) = db::runs::get_by_id(&conn, &id) {
        if run.status == "running" {
            return Err(StatusCode::CONFLICT);
        }
    }
    conn.execute("DELETE FROM run_logs WHERE run_id = ?1", [&id]).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    conn.execute("DELETE FROM runs WHERE id = ?1", [&id]).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn clear_runs(
    State(state): State<AppState>,
) -> Result<Json<Value>, StatusCode> {
    let conn = state.lock().unwrap();
    conn.execute("DELETE FROM run_logs WHERE run_id IN (SELECT id FROM runs WHERE status != 'running')", [])
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let changes = conn.execute("DELETE FROM runs WHERE status != 'running'", [])
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    Ok(Json(json!({ "deletedCount": changes })))
}
