use axum::{Router, Json, extract::{State, Query}, http::StatusCode};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use rusqlite::Connection;

pub type AppState = Arc<Mutex<Connection>>;

pub fn routes(state: AppState) -> Router {
    Router::new()
        .route("/", axum::routing::get(browse_dir))
        .with_state(state)
}

#[derive(Deserialize)]
struct BrowseParams {
    path: Option<String>,
}

async fn browse_dir(
    Query(params): Query<BrowseParams>,
) -> Result<Json<Value>, StatusCode> {
    let dir = params.path.unwrap_or_else(|| "/".to_string());

    // Security: block sensitive directories
    let blocked = ["/etc", "/proc", "/sys", "/dev", "/root", "/boot"];
    if blocked.iter().any(|b| dir.starts_with(b)) {
        return Err(StatusCode::FORBIDDEN);
    }

    let read_dir = std::fs::read_dir(&dir).map_err(|_| StatusCode::NOT_FOUND)?;

    let mut entries = Vec::new();
    for entry in read_dir.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        // Skip hidden files
        if name.starts_with('.') {
            continue;
        }
        let is_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);
        let path = format!("{}/{}", dir.trim_end_matches('/'), name);
        entries.push(json!({
            "name": name,
            "path": path,
            "isDirectory": is_dir,
        }));
    }

    // Sort: directories first, then files
    entries.sort_by(|a, b| {
        let a_is_dir = a["isDirectory"].as_bool().unwrap_or(false);
        let b_is_dir = b["isDirectory"].as_bool().unwrap_or(false);
        b_is_dir.cmp(&a_is_dir).then_with(|| {
            a["name"].as_str().unwrap_or("").cmp(b["name"].as_str().unwrap_or(""))
        })
    });

    Ok(Json(json!({
        "path": dir,
        "entries": entries,
    })))
}
