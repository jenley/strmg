use axum::{Router, Json, extract::State, http::StatusCode};
use serde_json::{json, Value};

use super::AppState;
use crate::db;

pub fn routes(state: AppState) -> Router {
    Router::new()
        .route("/export", axum::routing::get(export_backup))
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
