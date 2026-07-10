use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use serde::Deserialize;
use serde_json::json;
use std::sync::{Arc, Mutex};

use crate::ws::WsHub;

pub type AppState = (Arc<Mutex<rusqlite::Connection>>, Arc<WsHub>);

#[derive(Deserialize)]
pub struct WsParams {
    token: Option<String>,
}

pub async fn ws_handler(
    ws: WebSocketUpgrade,
    State((conn, hub)): State<AppState>,
    Query(params): Query<WsParams>,
) -> impl IntoResponse {
    // Validate token from query parameter
    let token = match params.token {
        Some(t) => t,
        None => return StatusCode::UNAUTHORIZED.into_response(),
    };

    let valid = {
        let c = conn.lock().unwrap();
        c.query_row(
            "SELECT value FROM settings WHERE key = 'session_token_hash'",
            [],
            |row| row.get::<_, String>(0),
        ).map(|stored| crate::auth::verify_token(&token, &stored)).unwrap_or(false)
    };

    if !valid {
        return StatusCode::UNAUTHORIZED.into_response();
    }

    ws.on_upgrade(move |socket| handle_socket(socket, hub)).into_response()
}

async fn handle_socket(mut socket: WebSocket, hub: Arc<WsHub>) {
    let mut run_rx = hub.subscribe();

    let msg = json!({ "type": "connected" }).to_string();
    let _ = socket.send(Message::Text(msg.into())).await;

    loop {
        tokio::select! {
            client_msg = socket.recv() => {
                match client_msg {
                    Some(Ok(Message::Close(_))) | None => break,
                    _ => {}
                }
            }
            Ok(run_msg) = run_rx.recv() => {
                let payload = json!({
                    "type": run_msg.msg_type,
                    "runId": run_msg.run_id,
                    "data": run_msg.data
                });
                let _ = socket.send(Message::Text(payload.to_string().into())).await;
            }
        }
    }
}
