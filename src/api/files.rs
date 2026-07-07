use axum::{Router, Json, extract::{State, Query}, http::StatusCode};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use rusqlite::Connection;

pub type AppState = Arc<Mutex<Connection>>;

pub fn routes(state: AppState) -> Router {
    Router::new()
        .route("/", axum::routing::get(browse_files))
        .route("/content", axum::routing::get(read_content))
        .with_state(state)
}

#[derive(Deserialize)]
struct BrowseParams {
    #[serde(default)]
    root_id: Option<String>,
    #[serde(default)]
    directory: Option<String>,
}

async fn browse_files(
    State(state): State<AppState>,
    Query(params): Query<BrowseParams>,
) -> Json<Value> {
    // For V1: browse files from tasks' target directories
    let conn = state.lock().unwrap();
    let tasks = crate::db::tasks::list(&conn).unwrap_or_default();

    let mut entries = Vec::new();
    for task in &tasks {
        let dir = if let Some(ref d) = params.directory {
            format!("{}/{}", task.target_path, d)
        } else {
            task.target_path.clone()
        };

        if let Ok(read_dir) = std::fs::read_dir(&dir) {
            for entry in read_dir.flatten() {
                let name = entry.file_name().to_string_lossy().to_string();
                let is_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);
                entries.push(json!({
                    "name": name,
                    "isDirectory": is_dir,
                    "path": format!("{}/{}", dir, name),
                    "taskName": task.name,
                }));
            }
        }
    }

    Json(json!({ "entries": entries }))
}

#[derive(Deserialize)]
struct ContentParams {
    path: String,
}

async fn read_content(
    Query(params): Query<ContentParams>,
) -> Result<Json<Value>, StatusCode> {
    match std::fs::read_to_string(&params.path) {
        Ok(content) => Ok(Json(json!({ "content": content }))),
        Err(_) => Err(StatusCode::NOT_FOUND),
    }
}
