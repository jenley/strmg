use axum::{Router, Json, extract::State};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use rusqlite::Connection;

pub type AppState = Arc<Mutex<Connection>>;

pub fn routes(state: AppState) -> Router {
    Router::new()
        .route("/", axum::routing::get(get_config).put(update_config))
        .with_state(state)
}

async fn get_config(State(state): State<AppState>) -> Json<Value> {
    let conn = state.lock().unwrap();
    let settings = load_settings_map(&conn);

    let timezone = settings.get("timezone").cloned().unwrap_or_else(|| "Asia/Shanghai".to_string());
    let log_retention_days: i64 = settings.get("log_retention_days")
        .and_then(|v| v.parse().ok()).unwrap_or(30);
    let max_run_history: i64 = settings.get("max_run_history")
        .and_then(|v| v.parse().ok()).unwrap_or(20);
    let log_cleanup_enabled = settings.get("log_cleanup_enabled")
        .map(|v| v == "true" || v == "1").unwrap_or(true);

    Json(json!({
        "timezone": timezone,
        "logRetentionDays": log_retention_days,
        "maxRunHistory": max_run_history,
        "logCleanupEnabled": log_cleanup_enabled,
    }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ConfigUpdate {
    #[serde(default)]
    timezone: Option<String>,
    #[serde(default)]
    log_retention_days: Option<i64>,
    #[serde(default)]
    max_run_history: Option<i64>,
    #[serde(default)]
    log_cleanup_enabled: Option<bool>,
}

async fn update_config(
    State(state): State<AppState>,
    Json(body): Json<ConfigUpdate>,
) -> Json<Value> {
    let conn = state.lock().unwrap();

    if let Some(tz) = body.timezone {
        set_setting(&conn, "timezone", &tz);
    }
    if let Some(days) = body.log_retention_days {
        set_setting(&conn, "log_retention_days", &days.to_string());
    }
    if let Some(max) = body.max_run_history {
        set_setting(&conn, "max_run_history", &max.to_string());
    }
    if let Some(enabled) = body.log_cleanup_enabled {
        set_setting(&conn, "log_cleanup_enabled", if enabled { "true" } else { "false" });
    }

    let settings = load_settings_map(&conn);
    let timezone = settings.get("timezone").cloned().unwrap_or_else(|| "Asia/Shanghai".to_string());
    let log_retention_days: i64 = settings.get("log_retention_days").and_then(|v| v.parse().ok()).unwrap_or(30);
    let max_run_history: i64 = settings.get("max_run_history").and_then(|v| v.parse().ok()).unwrap_or(20);
    let log_cleanup_enabled = settings.get("log_cleanup_enabled").map(|v| v == "true" || v == "1").unwrap_or(true);

    Json(json!({
        "timezone": timezone,
        "logRetentionDays": log_retention_days,
        "maxRunHistory": max_run_history,
        "logCleanupEnabled": log_cleanup_enabled,
    }))
}

fn set_setting(conn: &Connection, key: &str, value: &str) {
    let _ = conn.execute(
        "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = ?2",
        [key, value],
    );
}

fn load_settings_map(conn: &Connection) -> std::collections::HashMap<String, String> {
    let mut map = std::collections::HashMap::new();
    let mut stmt = conn.prepare("SELECT key, value FROM settings").unwrap();
    let rows = stmt.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    }).unwrap();
    for row in rows.flatten() {
        map.insert(row.0, row.1);
    }
    map
}
