use axum::{Router, Json, extract::State, http::StatusCode};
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
    let settings = load_settings(&conn);
    Json(json!(settings))
}

#[derive(Deserialize)]
struct ConfigUpdate {
    #[serde(default)]
    timezone: Option<String>,
    #[serde(default)]
    log_retention_days: Option<i64>,
    #[serde(default)]
    max_run_history: Option<i64>,
}

async fn update_config(
    State(state): State<AppState>,
    Json(body): Json<ConfigUpdate>,
) -> Json<Value> {
    let conn = state.lock().unwrap();
    if let Some(tz) = body.timezone {
        let _ = conn.execute(
            "INSERT INTO settings (key, value) VALUES ('timezone', ?1) ON CONFLICT(key) DO UPDATE SET value = ?1",
            [&tz],
        );
    }
    if let Some(days) = body.log_retention_days {
        let _ = conn.execute(
            "INSERT INTO settings (key, value) VALUES ('log_retention_days', ?1) ON CONFLICT(key) DO UPDATE SET value = ?1",
            [days.to_string()],
        );
    }
    if let Some(max) = body.max_run_history {
        let _ = conn.execute(
            "INSERT INTO settings (key, value) VALUES ('max_run_history', ?1) ON CONFLICT(key) DO UPDATE SET value = ?1",
            [max.to_string()],
        );
    }
    let settings = load_settings(&conn);
    Json(json!(settings))
}

fn load_settings(conn: &Connection) -> Value {
    let mut settings = serde_json::Map::new();
    let mut stmt = conn.prepare("SELECT key, value FROM settings").unwrap();
    let rows = stmt.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    }).unwrap();
    for row in rows.flatten() {
        settings.insert(row.0, Value::String(row.1));
    }
    Value::Object(settings)
}
