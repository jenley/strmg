use axum::{Router, Json, extract::Query, http::StatusCode};
use serde::Deserialize;
use serde_json::{json, Value};

pub fn routes() -> Router {
    Router::new().route("/", axum::routing::get(browse_dir))
}

#[derive(Deserialize)]
struct BrowseParams {
    path: Option<String>,
}

async fn browse_dir(Query(params): Query<BrowseParams>) -> Result<Json<Value>, StatusCode> {
    let dir = params.path.unwrap_or_else(|| "/".to_string());

    let canonical = std::fs::canonicalize(&dir).map_err(|_| StatusCode::NOT_FOUND)?;

    let blocked = ["/etc", "/proc", "/sys", "/dev", "/root", "/boot", "/run", "/snap"];
    let dir_str = canonical.to_string_lossy();
    if blocked.iter().any(|b| dir_str == *b || dir_str.starts_with(&format!("{}/", b))) {
        return Err(StatusCode::FORBIDDEN);
    }

    let read_dir = std::fs::read_dir(&canonical).map_err(|_| StatusCode::NOT_FOUND)?;
    let dir_display = canonical.to_string_lossy().to_string();
    let parent = if dir_display == "/" {
        None
    } else {
        canonical.parent().map(|p| p.to_string_lossy().to_string())
    };

    let mut directories = Vec::new();
    for entry in read_dir.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') { continue; }
        if !entry.file_type().map(|t| t.is_dir()).unwrap_or(false) { continue; }
        directories.push(json!({ "name": name, "path": format!("{}/{}", dir_display.trim_end_matches('/'), name) }));
    }
    directories.sort_by(|a, b| a["name"].as_str().unwrap_or("").cmp(b["name"].as_str().unwrap_or("")));

    Ok(Json(json!({ "path": dir_display, "parent": parent, "directories": directories })))
}
