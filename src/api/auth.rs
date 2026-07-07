use axum::{Router, Json, extract::State, http::StatusCode};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use rusqlite::Connection;

use crate::auth;

pub type AppState = Arc<Mutex<Connection>>;

pub fn routes(state: AppState) -> Router {
    Router::new()
        .route("/login", axum::routing::post(login))
        .route("/setup-required", axum::routing::get(setup_required))
        .with_state(state)
}

async fn setup_required(State(state): State<AppState>) -> Json<Value> {
    let conn = state.lock().unwrap();
    let has_password: bool = conn.query_row(
        "SELECT COUNT(*) FROM settings WHERE key = 'admin_password_hash'",
        [],
        |row| row.get::<_, i64>(0),
    ).unwrap_or(0) > 0;
    Json(json!({ "setupRequired": !has_password }))
}

#[derive(Deserialize)]
struct LoginBody {
    password: String,
}

async fn login(
    State(state): State<AppState>,
    Json(body): Json<LoginBody>,
) -> Result<Json<Value>, StatusCode> {
    let conn = state.lock().unwrap();

    let stored_hash: String = conn.query_row(
        "SELECT value FROM settings WHERE key = 'admin_password_hash'",
        [],
        |row| row.get(0),
    ).map_err(|_| StatusCode::UNAUTHORIZED)?;

    if !auth::verify_password(&body.password, &stored_hash) {
        return Err(StatusCode::UNAUTHORIZED);
    }

    // Generate session token
    let token = auth::generate_token();
    let token_hash = auth::hash_token(&token);
    let _ = conn.execute(
        "INSERT OR REPLACE INTO settings (key, value) VALUES ('session_token_hash', ?1)",
        [&token_hash],
    );

    Ok(Json(json!({ "token": token })))
}
