use serde::{Deserialize, Serialize};

pub const DEFAULT_EXTENSIONS: &str = "mp4,mkv";
pub const DEFAULT_FORMAT: &str = "relative";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub id: i64,
    pub name: String,
    pub source_path: String,
    pub target_path: String,
    pub cron: String,
    pub max_concurrency: i64,
    pub download_extensions: String,
    pub download_subtitles: bool,
    pub overwrite_existing: bool,
    pub enabled: bool,
    pub strm_format: String,
    pub custom_url_prefix: String,
    pub delete_orphaned: bool,
    pub watch_enabled: bool,
    pub detect_duplicates: bool,
    pub created_at: String,
    pub updated_at: String,
    pub last_run_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewTask {
    pub name: String,
    pub source_path: String,
    pub target_path: String,
    pub cron: String,
    pub max_concurrency: i64,
    pub download_extensions: String,
    pub download_subtitles: bool,
    pub overwrite_existing: bool,
    pub enabled: bool,
    pub strm_format: String,
    pub custom_url_prefix: String,
    pub delete_orphaned: bool,
    pub watch_enabled: bool,
    pub detect_duplicates: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    pub id: String,
    pub task_id: i64,
    pub task_name: String,
    pub trigger_type: String,
    pub started_at: String,
    pub completed_at: Option<String>,
    pub status: String,
    pub message: String,
    pub processed_count: i64,
    pub subtitle_count: i64,
    pub skipped_count: i64,
    pub failure_count: i64,
    pub duplicate_count: i64,
}

#[derive(Debug, Clone, Default)]
pub struct RunStats {
    pub processed: u64,
    pub subtitle: u64,
    pub skipped: u64,
    pub failure: u64,
    pub duplicate: u64,
}

impl Default for NewTask {
    fn default() -> Self {
        Self {
            name: String::new(),
            source_path: String::new(),
            target_path: String::new(),
            cron: String::new(),
            max_concurrency: 5,
            download_extensions: "mp4,mkv".into(),
            download_subtitles: false,
            overwrite_existing: false,
            enabled: true,
            strm_format: "relative".into(),
            custom_url_prefix: String::new(),
            delete_orphaned: false,
            watch_enabled: false,
            detect_duplicates: false,
        }
    }
}
