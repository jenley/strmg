pub mod auth;
pub mod backup;
pub mod browse;
pub mod container_logs;
pub mod preview;
pub mod tasks;
pub mod runs;
pub mod config_api;
pub mod files;
pub mod webhook;
pub mod ws;

use axum::Router;
use axum::extract::Request;
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Json, Response};
use serde_json::json;
use std::sync::{Arc, Mutex};
use rusqlite::Connection;


pub type AppState = Arc<Mutex<Connection>>;

/// Paths exempt from authentication
const AUTH_EXEMPT: &[&str] = &[
    "/api/auth/login",
    "/api/auth/setup-required",
    "/api/auth/setup-password",
    "/api/health",
    "/api/webhook/clouddrive2",
];

async fn auth_middleware(
    axum::extract::State(state): axum::extract::State<AppState>,
    req: Request,
    next: Next,
) -> Response {
    let path = req.uri().path();

    // Skip auth for exempt paths
    if AUTH_EXEMPT.contains(&path) {
        return next.run(req).await;
    }

    // Extract Bearer token
    let token = req.headers()
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "));

    let token = match token {
        Some(t) => t,
        None => return (axum::http::StatusCode::UNAUTHORIZED, Json(json!({ "error": "missing token" }))).into_response(),
    };

    // Verify token against stored session hash
    let valid = {
        let conn = state.lock().unwrap();
        conn.query_row(
            "SELECT value FROM settings WHERE key = 'session_token_hash'",
            [],
            |row| row.get::<_, String>(0),
        ).map(|stored| crate::auth::verify_token(token, &stored)).unwrap_or(false)
    };

    if !valid {
        return (axum::http::StatusCode::UNAUTHORIZED, Json(json!({ "error": "invalid token" }))).into_response();
    }

    next.run(req).await
}

/// Build API router with auth middleware applied.
pub fn router(state: AppState, hub: Arc<crate::ws::WsHub>, watcher: Arc<crate::watcher::WatchManager>) -> Router {
    let api_routes = Router::new()
        .nest("/api/auth", auth::routes(state.clone()))
        .nest("/api/backup", backup::routes(state.clone()))
        .nest("/api/browse", browse::routes())
        .nest("/api/container", container_logs::routes(state.clone()))
        .nest("/api/preview", preview::routes())
        .nest("/api/tasks", tasks::routes(state.clone(), hub, watcher))
        .nest("/api/runs", runs::routes(state.clone()))
        .nest("/api/config", config_api::routes(state.clone()))
        .nest("/api/files", files::routes(state.clone()))
        .nest("/api/webhook", webhook::routes(state.clone()))
        .route("/api/health", axum::routing::get(health));

    // Auth middleware only protects API routes, not WebSocket or static files
    api_routes.layer(middleware::from_fn_with_state(state, auth_middleware))
}

async fn health() -> Json<serde_json::Value> {
    Json(json!({ "ok": true }))
}
