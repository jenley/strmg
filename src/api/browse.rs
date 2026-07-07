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

    // Calculate parent path
    let parent = if dir == "/" {
        None
    } else {
        let trimmed = dir.trim_end_matches('/');
        trimmed.rfind('/').map(|i| {
            if i == 0 { "/".to_string() } else { trimmed[..i].to_string() }
        })
    };

    let mut directories = Vec::new();

    for entry in read_dir.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        // Skip hidden files
        if name.starts_with('.') {
            continue;
        }
        let is_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);
        if !is_dir {
            continue; // Only show directories for path browser
        }
        let path = format!("{}/{}", dir.trim_end_matches('/'), name);
        directories.push(json!({
            "name": name,
            "path": path,
        }));
    }

    // Sort directories alphabetically
    directories.sort_by(|a, b| {
        a["name"].as_str().unwrap_or("").cmp(b["name"].as_str().unwrap_or(""))
    });

    Ok(Json(json!({
        "path": dir,
        "parent": parent,
        "directories": directories,
    })))
}
