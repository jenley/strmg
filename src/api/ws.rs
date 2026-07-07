use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::State;
use axum::response::IntoResponse;
use serde_json::json;
use std::sync::Arc;

use crate::ws::WsHub;

pub type AppState = Arc<WsHub>;

pub async fn ws_handler(
    ws: WebSocketUpgrade,
    State(hub): State<AppState>,
) -> impl IntoResponse {
    ws.on_upgrade(move |socket| handle_socket(socket, hub))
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
