use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Query, State};
use axum::response::IntoResponse;
use serde::Deserialize;
use serde_json::json;
use std::sync::{Arc, Mutex};
use rusqlite::Connection;

use crate::ws::WsHub;

pub type AppState = (Arc<Mutex<Connection>>, Arc<WsHub>);

#[derive(Deserialize)]
pub struct WsParams {
    token: Option<String>,
}

pub async fn ws_handler(
    ws: WebSocketUpgrade,
    Query(params): Query<WsParams>,
    State((conn, hub)): State<AppState>,
) -> impl IntoResponse {
    ws.on_upgrade(move |socket| handle_socket(socket, hub))
}

async fn handle_socket(mut socket: WebSocket, hub: Arc<WsHub>) {
    let mut run_rx = hub.subscribe_runs();
    let mut file_rx = hub.subscribe_file_changes();

    // Send initial connected message
    let msg = json!({ "type": "connected" }).to_string();
    let _ = socket.send(Message::Text(msg.into())).await;

    loop {
        tokio::select! {
            // Receive from client
            client_msg = socket.recv() => {
                match client_msg {
                    Some(Ok(Message::Text(text))) => {
                        // Parse client message (subscribeRun, subscribeFileChanges)
                        // For V1: just acknowledge, broadcast all to all clients
                        let _ = text;
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    _ => {}
                }
            }
            // Broadcast run updates
            Ok(run_msg) = run_rx.recv() => {
                let payload = json!({
                    "type": run_msg.msg_type,
                    "runId": run_msg.run_id,
                    "data": run_msg.data
                });
                let _ = socket.send(Message::Text(payload.to_string().into())).await;
            }
            // Broadcast file changes
            Ok(file_msg) = file_rx.recv() => {
                let payload = json!({
                    "type": "fileChange",
                    "taskId": file_msg.task_id,
                    "change": {
                        "type": file_msg.change_type,
                        "path": file_msg.path
                    }
                });
                let _ = socket.send(Message::Text(payload.to_string().into())).await;
            }
        }
    }
}
