pub mod auth;
pub mod browse;
pub mod tasks;
pub mod runs;
pub mod config_api;
pub mod files;
pub mod ws;

use axum::Router;
use axum::http::StatusCode;
use axum::response::Json;
use serde_json::json;
use std::sync::{Arc, Mutex};
use rusqlite::Connection;
use tower_http::cors::CorsLayer;

pub type AppState = Arc<Mutex<Connection>>;

pub fn router(state: AppState) -> Router {
    Router::new()
        .nest("/api/auth", auth::routes(state.clone()))
        .nest("/api/browse", browse::routes(state.clone()))
        .nest("/api/tasks", tasks::routes(state.clone()))
        .nest("/api/runs", runs::routes(state.clone()))
        .nest("/api/config", config_api::routes(state.clone()))
        .nest("/api/files", files::routes(state.clone()))
        .route("/api/health", axum::routing::get(health))
        .layer(CorsLayer::permissive())
}

async fn health() -> Json<serde_json::Value> {
    Json(json!({ "ok": true }))
}
