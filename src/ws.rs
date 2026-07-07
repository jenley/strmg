use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tokio::sync::broadcast;

/// Hub for managing WebSocket subscriptions
pub struct WsHub {
    /// Broadcast channel for run progress updates
    run_tx: broadcast::Sender<RunMessage>,
    /// Broadcast channel for file change events
    file_tx: broadcast::Sender<FileChangeMessage>,
}

#[derive(Clone, Debug, serde::Serialize)]
pub struct RunMessage {
    pub run_id: String,
    pub msg_type: String, // "snapshot" or "patch"
    pub data: serde_json::Value,
}

#[derive(Clone, Debug, serde::Serialize)]
pub struct FileChangeMessage {
    pub task_id: i64,
    pub change_type: String,
    pub path: String,
}

impl WsHub {
    pub fn new() -> Self {
        let (run_tx, _) = broadcast::channel(100);
        let (file_tx, _) = broadcast::channel(50);
        Self { run_tx, file_tx }
    }

    /// Broadcast a run snapshot (full state)
    pub fn broadcast_run_snapshot(&self, run_id: &str, run: &serde_json::Value) {
        let msg = RunMessage {
            run_id: run_id.to_string(),
            msg_type: "runSnapshot".into(),
            data: run.clone(),
        };
        let _ = self.run_tx.send(msg);
    }

    /// Broadcast a run patch (incremental update)
    pub fn broadcast_run_patch(&self, run_id: &str, patch: &serde_json::Value) {
        let msg = RunMessage {
            run_id: run_id.to_string(),
            msg_type: "runPatch".into(),
            data: patch.clone(),
        };
        let _ = self.run_tx.send(msg);
    }

    /// Broadcast a file change event
    pub fn broadcast_file_change(&self, task_id: i64, change_type: &str, path: &str) {
        let msg = FileChangeMessage {
            task_id,
            change_type: change_type.into(),
            path: path.into(),
        };
        let _ = self.file_tx.send(msg);
    }

    /// Subscribe to run updates
    pub fn subscribe_runs(&self) -> broadcast::Receiver<RunMessage> {
        self.run_tx.subscribe()
    }

    /// Subscribe to file changes
    pub fn subscribe_file_changes(&self) -> broadcast::Receiver<FileChangeMessage> {
        self.file_tx.subscribe()
    }
}
