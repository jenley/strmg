use axum::{Router, Json, extract::State, http::StatusCode, http::header::HeaderMap};
use serde::Deserialize;
use serde_json::{json, Value};
use rusqlite::Connection;

use super::AppState;
use crate::auth;

pub fn routes(state: AppState) -> Router {
    Router::new()
        .route("/login", axum::routing::post(login))
        .route("/me", axum::routing::get(me))
        .route("/setup-required", axum::routing::get(setup_required))
        .route("/setup-password", axum::routing::post(setup_password))
        .route("/password", axum::routing::put(change_password))
        .route("/logout", axum::routing::post(logout))
        .with_state(state)
}

fn get_token_from_header(headers: &HeaderMap) -> Option<String> {
    headers.get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(|s| s.to_string())
}

fn verify_session(conn: &Connection, token: &str) -> bool {
    conn.query_row(
        "SELECT value FROM settings WHERE key = 'session_token_hash'",
        [],
        |row| row.get::<_, String>(0),
    ).map(|stored| auth::verify_token(token, &stored)).unwrap_or(false)
}

async fn setup_required(State(state): State<AppState>) -> Json<Value> {
    let conn = state.lock().unwrap();
    let has_password: bool = conn.query_row(
        "SELECT COUNT(*) FROM settings WHERE key = 'admin_password_hash'",
        [],
        |row| row.get::<_, i64>(0),
    ).unwrap_or(0) > 0;
    Json(json!({ "required": !has_password }))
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

    let token = auth::generate_token();
    let token_hash = auth::hash_token(&token);
    conn.execute(
        "INSERT OR REPLACE INTO settings (key, value) VALUES ('session_token_hash', ?1)",
        [&token_hash],
    ).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

    Ok(Json(json!({ "token": token })))
}

async fn me(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, StatusCode> {
    let token = get_token_from_header(&headers).ok_or(StatusCode::UNAUTHORIZED)?;
    let conn = state.lock().unwrap();
    if verify_session(&conn, &token) {
        Ok(Json(json!({ "ok": true })))
    } else {
        Err(StatusCode::UNAUTHORIZED)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SetupPasswordBody {
    new_password: String,
}

async fn setup_password(
    State(state): State<AppState>,
    Json(body): Json<SetupPasswordBody>,
) -> Result<Json<Value>, StatusCode> {
    if body.new_password.len() < 8 {
        return Err(StatusCode::BAD_REQUEST);
    }

    let conn = state.lock().unwrap();

    // Check if the current password is the default "admin" — allow overwrite
    let stored_hash: String = match conn.query_row(
        "SELECT value FROM settings WHERE key = 'admin_password_hash'",
        [],
        |row| row.get(0),
    ) {
        Ok(h) => h,
        Err(_) => String::new(),
    };
    let is_default = stored_hash == auth::hash_password("admin");
    if !stored_hash.is_empty() && !is_default {
        return Err(StatusCode::CONFLICT);
    }

    let hash = auth::hash_password(&body.new_password);
    conn.execute(
        "INSERT OR REPLACE INTO settings (key, value) VALUES ('admin_password_hash', ?1)",
        [&hash],
    ).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

    let token = auth::generate_token();
    let token_hash = auth::hash_token(&token);
    conn.execute(
        "INSERT OR REPLACE INTO settings (key, value) VALUES ('session_token_hash', ?1)",
        [&token_hash],
    ).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

    Ok(Json(json!({ "token": token })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChangePasswordBody {
    new_password: String,
}

async fn change_password(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<ChangePasswordBody>,
) -> Result<Json<Value>, StatusCode> {
    let token = get_token_from_header(&headers).ok_or(StatusCode::UNAUTHORIZED)?;
    let conn = state.lock().unwrap();
    if !verify_session(&conn, &token) {
        return Err(StatusCode::UNAUTHORIZED);
    }

    if body.new_password.len() < 8 {
        return Err(StatusCode::BAD_REQUEST);
    }

    let hash = auth::hash_password(&body.new_password);
    conn.execute(
        "UPDATE settings SET value = ?1 WHERE key = 'admin_password_hash'",
        [&hash],
    ).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

    let new_token = auth::generate_token();
    let token_hash = auth::hash_token(&new_token);
    conn.execute(
        "INSERT OR REPLACE INTO settings (key, value) VALUES ('session_token_hash', ?1)",
        [&token_hash],
    ).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

    Ok(Json(json!({ "token": new_token })))
}

async fn logout(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, StatusCode> {
    let token = get_token_from_header(&headers).ok_or(StatusCode::UNAUTHORIZED)?;
    let conn = state.lock().unwrap();
    if !verify_session(&conn, &token) {
        return Err(StatusCode::UNAUTHORIZED);
    }

    conn.execute("DELETE FROM settings WHERE key = 'session_token_hash'", [])
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    Ok(Json(json!({ "ok": true })))
}
