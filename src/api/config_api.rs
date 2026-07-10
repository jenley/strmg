use axum::{Router, Json, extract::State, http::StatusCode};
use serde::Deserialize;
use serde_json::{json, Value};
use rusqlite::Connection;

use super::AppState;

pub fn routes(state: AppState) -> Router {
    Router::new()
        .route("/", axum::routing::get(get_config).put(update_config))
        .with_state(state)
}

fn build_config_response(conn: &Connection) -> Json<Value> {
    let settings = load_settings_map(conn);
    let timezone = settings.get("timezone").cloned().unwrap_or_else(|| "Asia/Shanghai".to_string());
    let log_retention_days: i64 = settings.get("log_retention_days").and_then(|v| v.parse().ok()).unwrap_or(30);
    let max_run_history: i64 = settings.get("max_run_history").and_then(|v| v.parse().ok()).unwrap_or(20);
    let log_cleanup_enabled = settings.get("log_cleanup_enabled").map(|v| v == "true" || v == "1").unwrap_or(true);
    let webhook_cache_enabled = settings.get("webhook_cache_enabled").map(|v| v == "true" || v == "1").unwrap_or(false);

    Json(json!({
        "timezone": timezone,
        "logRetentionDays": log_retention_days,
        "maxRunHistory": max_run_history,
        "logCleanupEnabled": log_cleanup_enabled,
        "webhookCacheEnabled": webhook_cache_enabled,
    }))
}

async fn get_config(State(state): State<AppState>) -> Json<Value> {
    let conn = state.lock().unwrap();
    build_config_response(&conn)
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
    #[serde(default)]
    webhook_cache_enabled: Option<bool>,
}

async fn update_config(
    State(state): State<AppState>,
    Json(body): Json<ConfigUpdate>,
) -> Result<Json<Value>, StatusCode> {
    let conn = state.lock().unwrap();

    if let Some(tz) = body.timezone {
        set_setting(&conn, "timezone", &tz).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    }
    if let Some(days) = body.log_retention_days {
        set_setting(&conn, "log_retention_days", &days.to_string()).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    }
    if let Some(max) = body.max_run_history {
        set_setting(&conn, "max_run_history", &max.to_string()).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
        // Trigger cleanup with the new limit
        let _ = crate::db::runs::cleanup_old_runs(&conn, max);
    }
    if let Some(enabled) = body.log_cleanup_enabled {
        set_setting(&conn, "log_cleanup_enabled", if enabled { "true" } else { "false" }).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    }
    if let Some(enabled) = body.webhook_cache_enabled {
        set_setting(&conn, "webhook_cache_enabled", if enabled { "true" } else { "false" }).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    }

    // Trigger log cleanup when settings change
    crate::db::cleanup_old_logs(&conn);

    Ok(build_config_response(&conn))
}

fn set_setting(conn: &Connection, key: &str, value: &str) -> Result<(), rusqlite::Error> {
    conn.execute(
        "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = ?2",
        [key, value],
    )?;
    Ok(())
}

fn load_settings_map(conn: &Connection) -> std::collections::HashMap<String, String> {
    let sensitive = ["admin_password_hash", "session_token_hash"];
    let mut map = std::collections::HashMap::new();
    let mut stmt = match conn.prepare("SELECT key, value FROM settings") {
        Ok(s) => s,
        Err(_) => return map,
    };
    let rows = match stmt.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    }) {
        Ok(r) => r,
        Err(_) => return map,
    };
    for row in rows.flatten() {
        if sensitive.contains(&row.0.as_str()) {
            continue;
        }
        map.insert(row.0, row.1);
    }
    map
}
