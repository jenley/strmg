use axum::{Router, Json, extract::{State, Query}, http::StatusCode};
use serde::Deserialize;
use serde_json::{json, Value};

use super::AppState;

pub fn routes(state: AppState) -> Router {
    Router::new()
        .route("/", axum::routing::get(browse_files))
        .route("/content", axum::routing::get(read_content))
        .with_state(state)
}

#[derive(Deserialize)]
struct BrowseParams {
    #[serde(default)]
    directory: Option<String>,
}

async fn browse_files(
    State(state): State<AppState>,
    Query(params): Query<BrowseParams>,
) -> Json<Value> {
    let conn = state.lock().unwrap();
    let tasks = crate::db::tasks::list(&conn).unwrap_or_default();

    let mut entries = Vec::new();
    for task in &tasks {
        let dir = if let Some(ref d) = params.directory {
            // Reject path traversal attempts
            if d.contains("..") {
                continue;
            }
            let candidate = format!("{}/{}", task.target_path, d);
            // Canonicalize and verify it stays within target_path
            match std::fs::canonicalize(&candidate) {
                Ok(canon) => {
                    let target_canon = std::fs::canonicalize(&task.target_path)
                        .unwrap_or_else(|_| std::path::PathBuf::from(&task.target_path));
                    if !canon.starts_with(&target_canon) {
                        continue;
                    }
                    canon.to_string_lossy().to_string()
                }
                Err(_) => continue,
            }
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
    State(state): State<AppState>,
    Query(params): Query<ContentParams>,
) -> Result<Json<Value>, StatusCode> {
    // Validate path is within one of the task's target directories
    let canonical = std::fs::canonicalize(&params.path).map_err(|_| StatusCode::NOT_FOUND)?;
    let conn = state.lock().unwrap();
    let tasks = crate::db::tasks::list(&conn).unwrap_or_default();
    let allowed = tasks.iter().any(|t| {
        std::fs::canonicalize(&t.target_path)
            .ok()
            .is_some_and(|target| canonical.starts_with(&target))
    });
    if !allowed {
        return Err(StatusCode::FORBIDDEN);
    }
    match std::fs::read_to_string(&canonical) {
        Ok(content) => Ok(Json(json!({ "content": content }))),
        Err(_) => Err(StatusCode::NOT_FOUND),
    }
}
