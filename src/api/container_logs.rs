use axum::{Router, Json, extract::{Query, State}, http::StatusCode};
use serde::Deserialize;
use serde_json::{json, Value};

use super::AppState;

pub fn routes(state: AppState) -> Router {
    Router::new()
        .route("/dates", axum::routing::get(log_dates))
        .route("/", axum::routing::get(log_content))
        .with_state(state)
}

async fn log_dates(State(state): State<AppState>) -> Json<Value> {
    let log_dir = {
        let conn = state.lock().unwrap();
        conn.query_row(
            "SELECT value FROM settings WHERE key = 'log_dir'",
            [],
            |row| row.get::<_, String>(0),
        ).unwrap_or_else(|_| "/app/data/logs".to_string())
    };
    let mut dates = Vec::new();

    if let Ok(entries) = std::fs::read_dir(log_dir) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            // Match pattern: strmg-YYYY-MM-DD.log
            if name.starts_with("strmg-") && name.ends_with(".log") {
                let date = name.strip_prefix("strmg-").unwrap().strip_suffix(".log").unwrap();
                dates.push(date.to_string());
            }
        }
    }

    dates.sort();
    dates.reverse();
    Json(json!(dates))
}

#[derive(Deserialize)]
struct LogParams {
    date: Option<String>,
    #[serde(default = "default_lines")]
    lines: usize,
    level: Option<String>,
}

fn default_lines() -> usize { 500 }

async fn log_content(
    State(state): State<AppState>,
    Query(params): Query<LogParams>,
) -> Result<Json<Value>, StatusCode> {
    let date = params.date.ok_or(StatusCode::BAD_REQUEST)?;
    // Validate date format strictly to prevent path traversal
    if !date.chars().all(|c| c.is_ascii_digit() || c == '-') || date.len() != 10 {
        return Err(StatusCode::BAD_REQUEST);
    }
    let log_dir = {
        let conn = state.lock().unwrap();
        conn.query_row(
            "SELECT value FROM settings WHERE key = 'log_dir'",
            [],
            |row| row.get::<_, String>(0),
        ).unwrap_or_else(|_| "/app/data/logs".to_string())
    };
    let log_path = format!("{}/strmg-{}.log", log_dir, date);
    // Canonicalize and verify the path stays within the log directory
    if let Ok(canonical) = std::fs::canonicalize(&log_path) {
        let log_dir_canon = std::fs::canonicalize(&log_dir).unwrap_or_else(|_| std::path::PathBuf::from(&log_dir));
        if !canonical.starts_with(&log_dir_canon) {
            return Err(StatusCode::FORBIDDEN);
        }
    }

    let content = std::fs::read_to_string(&log_path).map_err(|_| StatusCode::NOT_FOUND)?;

    let all_lines: Vec<&str> = content.lines().collect();
    let total = all_lines.len();

    // Filter by level if specified
    let filtered: Vec<&str> = if let Some(ref level) = params.level {
        all_lines.iter()
            .filter(|line| line.to_lowercase().contains(&level.to_lowercase()))
            .copied()
            .collect()
    } else {
        all_lines
    };

    // Take last N lines
    let start = if filtered.len() > params.lines { filtered.len() - params.lines } else { 0 };
    let lines: Vec<&str> = filtered[start..].to_vec();

    Ok(Json(json!({
        "lines": lines,
        "total": total,
    })))
}
