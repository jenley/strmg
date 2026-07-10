use tokio::sync::broadcast;

pub struct WsHub {
    run_tx: broadcast::Sender<RunMessage>,
}

#[derive(Clone, Debug, serde::Serialize)]
pub struct RunMessage {
    pub run_id: String,
    pub msg_type: String,
    pub data: serde_json::Value,
}

impl Default for WsHub {
    fn default() -> Self {
        Self::new()
    }
}

impl WsHub {
    pub fn new() -> Self {
        let (run_tx, _) = broadcast::channel(100);
        Self { run_tx }
    }

    pub fn subscribe(&self) -> broadcast::Receiver<RunMessage> {
        self.run_tx.subscribe()
    }

    pub fn broadcast(&self, msg: RunMessage) {
        let _ = self.run_tx.send(msg);
    }
}
