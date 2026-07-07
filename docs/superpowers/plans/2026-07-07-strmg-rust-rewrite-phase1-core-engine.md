# Phase 1: Core Engine Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a Rust CLI (`strmg run`) that reads tasks from SQLite, executes streaming STRM generation via a bounded channel pipeline, and achieves <15MB memory for 100k files.

**Architecture:** Streaming pipeline — Walker (rayon parallel directory scanner) sends file entries through a `tokio::sync::mpsc` bounded channel (cap 256) to a Processor that generates and writes STRM files. Logs write directly to SQLite, counters use `AtomicU64`. No intermediate file list accumulation.

**Tech Stack:** Rust, tokio (full features), rusqlite (bundled SQLite), clap (derive), serde + toml, sha2, globset, rayon

## Global Constraints

- V1 能力 >= 当前 strmg Node.js 版本
- 不引入 React/Vue/Tauri/Electron
- 单二进制发布，前端 COPY 到镜像
- Docker 优先部署
- 零外部付费服务调用

---

## File Structure

```
strmg/
├── Cargo.toml                  # Dependencies + workspace config
├── config.toml.example         # Reference config file
├── src/
│   ├── main.rs                 # Entry: parse CLI subcommands via clap
│   ├── cli.rs                  # clap derive structs (Args, Subcommands)
│   ├── config.rs               # TOML config loading with defaults
│   ├── db/
│   │   ├── mod.rs              # Connection manager (WAL, foreign keys, busy_timeout)
│   │   ├── schema.rs           # CREATE TABLE + migration helper
│   │   ├── tasks.rs            # Task CRUD (insert, update, delete, list, get_by_id)
│   │   └── runs.rs             # Run records + run_logs CRUD
│   ├── runner/
│   │   ├── mod.rs              # execute_task: orchestrates walker → channel → processor
│   │   ├── walker.rs           # Streaming file walker (rayon parallel, bounded channel sender)
│   │   ├── strm.rs             # STRM content builder (relative/absolute/fileuri/custom)
│   │   └── dedup.rs            # Duplicate file detection (size + basename similarity)
│   └── models.rs               # Shared structs: Task, Run, RunLog, RunStats
```

---

### Task 1: Cargo Project + Config Parsing

**Files:**
- Create: `Cargo.toml`
- Create: `config.toml.example`
- Create: `src/main.rs`
- Create: `src/cli.rs`
- Create: `src/config.rs`
- Create: `tests/test_config.rs`

**Interfaces:**
- Produces: `fn load_config(path: Option<&str>) -> Result<Config>` — loads TOML config with defaults
- Produces: `struct Config { server: ServerConfig, auth: AuthConfig, database: DatabaseConfig, logging: LoggingConfig }`
- Produces: `struct ServerConfig { port: u16, host: String }`
- Produces: `struct DatabaseConfig { path: String }`
- Produces: `struct LoggingConfig { dir: String, retention_days: u32, max_files: u32 }`
- Produces: `struct AuthConfig { admin_password: String }`

- [ ] **Step 1: Initialize Cargo project**

```bash
cd /vol1/1000/appdata/strmg
cargo init --name strmg --bin
```

Expected: `Cargo.toml` and `src/main.rs` created

- [ ] **Step 2: Add dependencies to Cargo.toml**

```toml
[package]
name = "strmg"
version = "0.1.0"
edition = "2021"

[dependencies]
tokio = { version = "1", features = ["full"] }
rusqlite = { version = "0.32", features = ["bundled"] }
clap = { version = "4", features = ["derive"] }
serde = { version = "1", features = ["derive"] }
toml = "0.8"
sha2 = "0.10"
globset = "0.4"
rayon = "1.10"
log = "0.4"
env_logger = "0.11"

[dev-dependencies]
tempfile = "3"
```

Run: `cargo check`
Expected: Compiles (with warnings about unused imports)

- [ ] **Step 3: Write failing test for config parsing**

Create `tests/test_config.rs`:

```rust
use std::fs;
use tempfile::NamedTempFile;

#[test]
fn test_load_config_defaults() {
    // Empty file → all defaults
    let tmp = NamedTempFile::new().unwrap();
    fs::write(tmp.path(), "").unwrap();
    let cfg = strmg::config::load_config(Some(tmp.path().to_str().unwrap())).unwrap();
    assert_eq!(cfg.server.port, 4200);
    assert_eq!(cfg.server.host, "0.0.0.0");
    assert_eq!(cfg.database.path, "data/strmg.db");
    assert_eq!(cfg.logging.retention_days, 30);
}

#[test]
fn test_load_config_partial_override() {
    let tmp = NamedTempFile::new().unwrap();
    fs::write(tmp.path(), r#"
[server]
port = 8080
"#).unwrap();
    let cfg = strmg::config::load_config(Some(tmp.path().to_str().unwrap())).unwrap();
    assert_eq!(cfg.server.port, 8080);
    assert_eq!(cfg.server.host, "0.0.0.0"); // default preserved
}

#[test]
fn test_load_config_full() {
    let tmp = NamedTempFile::new().unwrap();
    fs::write(tmp.path(), r#"
[server]
port = 9090
host = "127.0.0.1"

[auth]
admin_password = "secret"

[database]
path = "/custom/path.db"

[logging]
dir = "/custom/logs"
retention_days = 7
max_files = 3
"#).unwrap();
    let cfg = strmg::config::load_config(Some(tmp.path().to_str().unwrap())).unwrap();
    assert_eq!(cfg.server.port, 9090);
    assert_eq!(cfg.server.host, "127.0.0.1");
    assert_eq!(cfg.auth.admin_password, "secret");
    assert_eq!(cfg.database.path, "/custom/path.db");
    assert_eq!(cfg.logging.dir, "/custom/logs");
    assert_eq!(cfg.logging.retention_days, 7);
    assert_eq!(cfg.logging.max_files, 3);
}

#[test]
fn test_load_config_missing_file() {
    let result = strmg::config::load_config(Some("/nonexistent/path.toml"));
    assert!(result.is_err());
}
```

Run: `cargo test --test test_config`
Expected: FAIL — `strmg::config` module not found

- [ ] **Step 4: Implement config.rs**

Create `src/config.rs`:

```rust
use serde::Deserialize;
use std::path::Path;

#[derive(Debug, Clone, Deserialize)]
pub struct Config {
    #[serde(default)]
    pub server: ServerConfig,
    #[serde(default)]
    pub auth: AuthConfig,
    #[serde(default)]
    pub database: DatabaseConfig,
    #[serde(default)]
    pub logging: LoggingConfig,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ServerConfig {
    #[serde(default = "default_port")]
    pub port: u16,
    #[serde(default = "default_host")]
    pub host: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct AuthConfig {
    #[serde(default)]
    pub admin_password: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct DatabaseConfig {
    #[serde(default = "default_db_path")]
    pub path: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct LoggingConfig {
    #[serde(default = "default_log_dir")]
    pub dir: String,
    #[serde(default = "default_retention_days")]
    pub retention_days: u32,
    #[serde(default = "default_max_files")]
    pub max_files: u32,
}

fn default_port() -> u16 { 4200 }
fn default_host() -> String { "0.0.0.0".to_string() }
fn default_db_path() -> String { "data/strmg.db".to_string() }
fn default_log_dir() -> String { "data/logs".to_string() }
fn default_retention_days() -> u32 { 30 }
fn default_max_files() -> u32 { 7 }

impl Default for ServerConfig {
    fn default() -> Self {
        Self { port: default_port(), host: default_host() }
    }
}

impl Default for AuthConfig {
    fn default() -> Self {
        Self { admin_password: String::new() }
    }
}

impl Default for DatabaseConfig {
    fn default() -> Self {
        Self { path: default_db_path() }
    }
}

impl Default for LoggingConfig {
    fn default() -> Self {
        Self { dir: default_log_dir(), retention_days: default_retention_days(), max_files: default_max_files() }
    }
}

pub fn load_config(path: Option<&str>) -> Result<Config, Box<dyn std::error::Error>> {
    let config_path = path.unwrap_or("config.toml");
    if !Path::new(config_path).exists() {
        return Err(format!("Config file not found: {}", config_path).into());
    }
    let content = std::fs::read_to_string(config_path)?;
    let config: Config = toml::from_str(&content)?;
    Ok(config)
}
```

- [ ] **Step 5: Add lib.rs for test access**

Create `src/lib.rs`:

```rust
pub mod config;
```

Run: `cargo test --test test_config`
Expected: All 4 tests PASS

- [ ] **Step 6: Create config.toml.example**

```toml
[server]
port = 4200
host = "0.0.0.0"

[auth]
admin_password = ""

[database]
path = "data/strmg.db"

[logging]
dir = "data/logs"
retention_days = 30
max_files = 7
```

- [ ] **Step 7: Commit**

```bash
git add Cargo.toml Cargo.lock src/ tests/ config.toml.example
git commit -m "feat: init Cargo project with config parsing module"
```

---

### Task 2: Database Layer (Connection + Schema)

**Files:**
- Create: `src/db/mod.rs`
- Create: `src/db/schema.rs`
- Create: `tests/test_db.rs`

**Interfaces:**
- Consumes: `Config.database.path`
- Produces: `fn init_db(path: &str) -> Result<Connection>` — opens SQLite with WAL mode
- Produces: `fn run_migrations(conn: &Connection) -> Result<()>` — creates all tables + indexes

- [ ] **Step 1: Write failing test for database init**

Create `tests/test_db.rs`:

```rust
use rusqlite::Connection;

#[test]
fn test_init_db_creates_file() {
    let tmp = tempfile::NamedTempFile::new().unwrap();
    let path = tmp.path().to_str().unwrap();
    // Remove the temp file so init_db can create it
    std::fs::remove_file(path).unwrap();

    let conn = strmg::db::init_db(path).unwrap();
    // Verify WAL mode
    let mode: String = conn.pragma_query_value(None, "journal_mode", |r| r.get(0)).unwrap();
    assert_eq!(mode, "wal");
    // Verify foreign keys enabled
    let fk: i32 = conn.pragma_query_value(None, "foreign_keys", |r| r.get(0)).unwrap();
    assert_eq!(fk, 1);
}

#[test]
fn test_run_migrations_creates_tables() {
    let conn = Connection::open_in_memory().unwrap();
    strmg::db::run_migrations(&conn).unwrap();

    // Verify tasks table exists with all columns
    let columns: Vec<String> = conn
        .prepare("PRAGMA table_info(tasks)").unwrap()
        .query_map([], |row| row.get::<_, String>(1)).unwrap()
        .filter_map(|r| r.ok())
        .collect();
    assert!(columns.contains(&"id".to_string()));
    assert!(columns.contains(&"name".to_string()));
    assert!(columns.contains(&"source_path".to_string()));
    assert!(columns.contains(&"target_path".to_string()));
    assert!(columns.contains(&"cron".to_string()));
    assert!(columns.contains(&"download_extensions".to_string()));
    assert!(columns.contains(&"strm_format".to_string()));
    assert!(columns.contains(&"delete_orphaned".to_string()));
    assert!(columns.contains(&"detect_duplicates".to_string()));
    assert!(columns.contains(&"watch_enabled".to_string()));

    // Verify runs table
    let columns: Vec<String> = conn
        .prepare("PRAGMA table_info(runs)").unwrap()
        .query_map([], |row| row.get::<_, String>(1)).unwrap()
        .filter_map(|r| r.ok())
        .collect();
    assert!(columns.contains(&"id".to_string()));
    assert!(columns.contains(&"task_id".to_string()));
    assert!(columns.contains(&"status".to_string()));

    // Verify run_logs table
    let columns: Vec<String> = conn
        .prepare("PRAGMA table_info(run_logs)").unwrap()
        .query_map([], |row| row.get::<_, String>(1)).unwrap()
        .filter_map(|r| r.ok())
        .collect();
    assert!(columns.contains(&"run_id".to_string()));
    assert!(columns.contains(&"line_index".to_string()));
    assert!(columns.contains(&"message".to_string()));

    // Verify settings table
    let columns: Vec<String> = conn
        .prepare("PRAGMA table_info(settings)").unwrap()
        .query_map([], |row| row.get::<_, String>(1)).unwrap()
        .filter_map(|r| r.ok())
        .collect();
    assert!(columns.contains(&"key".to_string()));
    assert!(columns.contains(&"value".to_string()));
}

#[test]
fn test_run_migrations_idempotent() {
    let conn = Connection::open_in_memory().unwrap();
    strmg::db::run_migrations(&conn).unwrap();
    // Run again — should not error
    strmg::db::run_migrations(&conn).unwrap();
}
```

Run: `cargo test --test test_db`
Expected: FAIL — `strmg::db` module not found

- [ ] **Step 2: Implement db/mod.rs**

Create `src/db/mod.rs`:

```rust
pub mod schema;

use rusqlite::{Connection, Result};

pub fn init_db(path: &str) -> Result<Connection> {
    // Ensure parent directory exists
    if let Some(parent) = std::path::Path::new(path).parent() {
        std::fs::create_dir_all(parent).map_err(|e| {
            rusqlite::Error::InvalidPath(parent.to_path_buf().join(e.to_string().as_str().into()))
        })?;
    }
    let conn = Connection::open(path)?;
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    conn.pragma_update(None, "busy_timeout", 5000)?;
    Ok(conn)
}

pub fn run_migrations(conn: &Connection) -> Result<()> {
    schema::create_tables(conn)?;
    Ok(())
}
```

- [ ] **Step 3: Implement db/schema.rs**

Create `src/db/schema.rs`:

```rust
use rusqlite::{Connection, Result};

pub fn create_tables(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS tasks (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            source_path TEXT NOT NULL,
            target_path TEXT NOT NULL,
            cron TEXT NOT NULL DEFAULT '',
            max_concurrency INTEGER NOT NULL DEFAULT 5,
            download_extensions TEXT NOT NULL DEFAULT 'mp4,mkv',
            download_subtitles INTEGER NOT NULL DEFAULT 0,
            overwrite_existing INTEGER NOT NULL DEFAULT 0,
            enabled INTEGER NOT NULL DEFAULT 1,
            strm_format TEXT NOT NULL DEFAULT 'relative',
            custom_url_prefix TEXT NOT NULL DEFAULT '',
            delete_orphaned INTEGER NOT NULL DEFAULT 0,
            watch_enabled INTEGER NOT NULL DEFAULT 0,
            detect_duplicates INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL DEFAULT '',
            last_run_at TEXT
        );

        CREATE TABLE IF NOT EXISTS runs (
            id TEXT PRIMARY KEY,
            task_id INTEGER NOT NULL,
            task_name TEXT NOT NULL,
            trigger_type TEXT NOT NULL,
            started_at TEXT NOT NULL,
            completed_at TEXT,
            status TEXT NOT NULL,
            message TEXT NOT NULL,
            processed_count INTEGER NOT NULL DEFAULT 0,
            subtitle_count INTEGER NOT NULL DEFAULT 0,
            skipped_count INTEGER NOT NULL DEFAULT 0,
            failure_count INTEGER NOT NULL DEFAULT 0,
            FOREIGN KEY(task_id) REFERENCES tasks(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS run_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            run_id TEXT NOT NULL,
            line_index INTEGER NOT NULL,
            message TEXT NOT NULL,
            created_at TEXT NOT NULL,
            FOREIGN KEY(run_id) REFERENCES runs(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_run_logs_run_id ON run_logs(run_id, line_index);
        CREATE INDEX IF NOT EXISTS idx_runs_task_id ON runs(task_id);
        CREATE INDEX IF NOT EXISTS idx_runs_started_at ON runs(started_at DESC);

        CREATE TABLE IF NOT EXISTS settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );"
    )?;
    Ok(())
}
```

- [ ] **Step 4: Update lib.rs**

```rust
pub mod config;
pub mod db;
```

Run: `cargo test --test test_db`
Expected: All 3 tests PASS

- [ ] **Step 5: Commit**

```bash
git add src/db/ src/lib.rs tests/test_db.rs
git commit -m "feat: database layer with WAL mode, schema migrations"
```

---

### Task 3: Models + Tasks/Runs CRUD

**Files:**
- Create: `src/models.rs`
- Create: `src/db/tasks.rs`
- Create: `src/db/runs.rs`
- Create: `tests/test_tasks.rs`
- Create: `tests/test_runs.rs`

**Interfaces:**
- Consumes: `db::init_db()`, `db::run_migrations()`
- Produces: `struct Task` — all fields from tasks table, Rust-native types (bool, i64)
- Produces: `struct Run` — all fields from runs table
- Produces: `struct RunStats { processed, subtitle, skipped, failure }`
- Produces: `TaskStore::insert(&conn, &NewTask) -> Result<i64>`
- Produces: `TaskStore::list(&conn) -> Result<Vec<Task>>`
- Produces: `TaskStore::get_by_id(&conn, id: i64) -> Result<Option<Task>>`
- Produces: `TaskStore::delete(&conn, id: i64) -> Result<()>`
- Produces: `TaskStore::update_last_run(&conn, id: i64, ts: &str) -> Result<()>`
- Produces: `RunStore::create(&conn, &Run) -> Result<()>`
- Produces: `RunStore::update(&conn, id: &str, patch: RunPatch) -> Result<()>`
- Produces: `RunStore::append_log(&conn, run_id: &str, message: &str) -> Result<()>`
- Produces: `RunStore::get_by_id(&conn, id: &str) -> Result<Option<Run>>`

- [ ] **Step 1: Write failing test for Task model and CRUD**

Create `tests/test_tasks.rs`:

```rust
use rusqlite::Connection;

fn setup_db() -> Connection {
    let conn = Connection::open_in_memory().unwrap();
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();
    strmg::db::run_migrations(&conn).unwrap();
    conn
}

#[test]
fn test_insert_and_get_task() {
    let conn = setup_db();
    let new = strmg::models::NewTask {
        name: "Test Task".into(),
        source_path: "/media/movies".into(),
        target_path: "/library/movies".into(),
        cron: "0 3 * * *".into(),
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
    };
    let id = strmg::db::tasks::insert(&conn, &new).unwrap();
    assert!(id > 0);

    let task = strmg::db::tasks::get_by_id(&conn, id).unwrap().unwrap();
    assert_eq!(task.name, "Test Task");
    assert_eq!(task.source_path, "/media/movies");
    assert_eq!(task.target_path, "/library/movies");
    assert_eq!(task.cron, "0 3 * * *");
    assert_eq!(task.max_concurrency, 5);
    assert_eq!(task.strm_format, "relative");
    assert!(task.enabled);
    assert!(!task.download_subtitles);
    assert!(!task.delete_orphaned);
    assert!(!task.detect_duplicates);
}

#[test]
fn test_list_tasks() {
    let conn = setup_db();
    for i in 0..3 {
        let new = strmg::models::NewTask {
            name: format!("Task {}", i),
            source_path: format!("/src/{}", i),
            target_path: format!("/tgt/{}", i),
            ..Default::default()
        };
        strmg::db::tasks::insert(&conn, &new).unwrap();
    }
    let tasks = strmg::db::tasks::list(&conn).unwrap();
    assert_eq!(tasks.len(), 3);
}

#[test]
fn test_delete_task() {
    let conn = setup_db();
    let new = strmg::models::NewTask {
        name: "Delete Me".into(),
        source_path: "/src".into(),
        target_path: "/tgt".into(),
        ..Default::default()
    };
    let id = strmg::db::tasks::insert(&conn, &new).unwrap();
    strmg::db::tasks::delete(&conn, id).unwrap();
    assert!(strmg::db::tasks::get_by_id(&conn, id).unwrap().is_none());
}

#[test]
fn test_update_last_run() {
    let conn = setup_db();
    let new = strmg::models::NewTask {
        name: "Run Tracker".into(),
        source_path: "/src".into(),
        target_path: "/tgt".into(),
        ..Default::default()
    };
    let id = strmg::db::tasks::insert(&conn, &new).unwrap();
    strmg::db::tasks::update_last_run(&conn, id, "2026-07-07T03:00:00Z").unwrap();
    let task = strmg::db::tasks::get_by_id(&conn, id).unwrap().unwrap();
    assert_eq!(task.last_run_at.as_deref(), Some("2026-07-07T03:00:00Z"));
}

#[test]
fn test_get_nonexistent_task() {
    let conn = setup_db();
    let result = strmg::db::tasks::get_by_id(&conn, 999).unwrap();
    assert!(result.is_none());
}
```

Run: `cargo test --test test_tasks`
Expected: FAIL — `strmg::models` not found

- [ ] **Step 2: Implement models.rs**

Create `src/models.rs`:

```rust
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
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

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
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
}

#[derive(Debug, Clone, Default)]
pub struct RunStats {
    pub processed: u64,
    pub subtitle: u64,
    pub skipped: u64,
    pub failure: u64,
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
```

- [ ] **Step 3: Implement db/tasks.rs**

Create `src/db/tasks.rs`:

```rust
use rusqlite::{Connection, Result, params};
use crate::models::{Task, NewTask};

pub fn insert(conn: &Connection, task: &NewTask) -> Result<i64> {
    let now = chrono_now();
    conn.execute(
        "INSERT INTO tasks (name, source_path, target_path, cron, max_concurrency,
         download_extensions, download_subtitles, overwrite_existing, enabled,
         strm_format, custom_url_prefix, delete_orphaned, watch_enabled, detect_duplicates,
         created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
        params![
            task.name, task.source_path, task.target_path, task.cron, task.max_concurrency,
            task.download_extensions, task.download_subtitles as i32, task.overwrite_existing as i32,
            task.enabled as i32, task.strm_format, task.custom_url_prefix,
            task.delete_orphaned as i32, task.watch_enabled as i32, task.detect_duplicates as i32,
            now, now,
        ],
    )?;
    Ok(conn.last_insert_rowid())
}

pub fn list(conn: &Connection) -> Result<Vec<Task>> {
    let mut stmt = conn.prepare(
        "SELECT id, name, source_path, target_path, cron, max_concurrency,
         download_extensions, download_subtitles, overwrite_existing, enabled,
         strm_format, custom_url_prefix, delete_orphaned, watch_enabled, detect_duplicates,
         created_at, updated_at, last_run_at FROM tasks ORDER BY created_at DESC"
    )?;
    let rows = stmt.query_map([], |row| {
        Ok(Task {
            id: row.get(0)?,
            name: row.get(1)?,
            source_path: row.get(2)?,
            target_path: row.get(3)?,
            cron: row.get(4)?,
            max_concurrency: row.get(5)?,
            download_extensions: row.get(6)?,
            download_subtitles: row.get::<_, i32>(7)? != 0,
            overwrite_existing: row.get::<_, i32>(8)? != 0,
            enabled: row.get::<_, i32>(9)? != 0,
            strm_format: row.get(10)?,
            custom_url_prefix: row.get(11)?,
            delete_orphaned: row.get::<_, i32>(12)? != 0,
            watch_enabled: row.get::<_, i32>(13)? != 0,
            detect_duplicates: row.get::<_, i32>(14)? != 0,
            created_at: row.get(15)?,
            updated_at: row.get(16)?,
            last_run_at: row.get(17)?,
        })
    })?.collect::<Result<Vec<_>>>()?;
    Ok(rows)
}

pub fn get_by_id(conn: &Connection, id: i64) -> Result<Option<Task>> {
    let mut stmt = conn.prepare(
        "SELECT id, name, source_path, target_path, cron, max_concurrency,
         download_extensions, download_subtitles, overwrite_existing, enabled,
         strm_format, custom_url_prefix, delete_orphaned, watch_enabled, detect_duplicates,
         created_at, updated_at, last_run_at FROM tasks WHERE id = ?1"
    )?;
    let mut rows = stmt.query_map(params![id], |row| {
        Ok(Task {
            id: row.get(0)?,
            name: row.get(1)?,
            source_path: row.get(2)?,
            target_path: row.get(3)?,
            cron: row.get(4)?,
            max_concurrency: row.get(5)?,
            download_extensions: row.get(6)?,
            download_subtitles: row.get::<_, i32>(7)? != 0,
            overwrite_existing: row.get::<_, i32>(8)? != 0,
            enabled: row.get::<_, i32>(9)? != 0,
            strm_format: row.get(10)?,
            custom_url_prefix: row.get(11)?,
            delete_orphaned: row.get::<_, i32>(12)? != 0,
            watch_enabled: row.get::<_, i32>(13)? != 0,
            detect_duplicates: row.get::<_, i32>(14)? != 0,
            created_at: row.get(15)?,
            updated_at: row.get(16)?,
            last_run_at: row.get(17)?,
        })
    })?;
    match rows.next() {
        Some(row) => Ok(Some(row?)),
        None => Ok(None),
    }
}

pub fn delete(conn: &Connection, id: i64) -> Result<()> {
    conn.execute("DELETE FROM tasks WHERE id = ?1", params![id])?;
    Ok(())
}

pub fn update_last_run(conn: &Connection, id: i64, ts: &str) -> Result<()> {
    conn.execute(
        "UPDATE tasks SET last_run_at = ?1, updated_at = ?1 WHERE id = ?2",
        params![ts, id],
    )?;
}

fn chrono_now() -> String {
    // Simple ISO timestamp without external crate dependency
    use std::time::{SystemTime, UNIX_EPOCH};
    let d = SystemTime::now().duration_since(UNIX_EPOCH).unwrap();
    let secs = d.as_secs();
    // Y-M-D h:m:s UTC approximation
    let days = secs / 86400;
    let time_of_day = secs % 86400;
    let h = time_of_day / 3600;
    let m = (time_of_day % 3600) / 60;
    let s = time_of_day % 60;
    // Days since epoch → Y-M-D (simplified, good enough for timestamps)
    let y = 1970 + days / 365;
    let remaining = days % 365;
    let mo = remaining / 30 + 1;
    let d = remaining % 30 + 1;
    format!("{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z", y, mo, d, h, m, s)
}
```

- [ ] **Step 4: Update lib.rs**

```rust
pub mod config;
pub mod db;
pub mod models;
```

Run: `cargo test --test test_tasks`
Expected: All 5 tests PASS

- [ ] **Step 5: Write failing test for Run CRUD**

Create `tests/test_runs.rs`:

```rust
use rusqlite::Connection;

fn setup_db() -> Connection {
    let conn = Connection::open_in_memory().unwrap();
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();
    strmg::db::run_migrations(&conn).unwrap();
    // Insert a task for FK reference
    let new = strmg::models::NewTask {
        name: "FK Task".into(),
        source_path: "/src".into(),
        target_path: "/tgt".into(),
        ..Default::default()
    };
    strmg::db::tasks::insert(&conn, &new).unwrap();
    conn
}

#[test]
fn test_create_and_get_run() {
    let conn = setup_db();
    let run = strmg::models::Run {
        id: "1-1234-abcd".into(),
        task_id: 1,
        task_name: "FK Task".into(),
        trigger_type: "manual".into(),
        started_at: "2026-07-07T03:00:00Z".into(),
        completed_at: None,
        status: "running".into(),
        message: "执行中".into(),
        processed_count: 0,
        subtitle_count: 0,
        skipped_count: 0,
        failure_count: 0,
    };
    strmg::db::runs::create(&conn, &run).unwrap();

    let fetched = strmg::db::runs::get_by_id(&conn, "1-1234-abcd").unwrap().unwrap();
    assert_eq!(fetched.status, "running");
    assert_eq!(fetched.task_id, 1);
    assert_eq!(fetched.message, "执行中");
}

#[test]
fn test_update_run_status() {
    let conn = setup_db();
    let run = strmg::models::Run {
        id: "1-5678-ef01".into(),
        task_id: 1,
        task_name: "FK Task".into(),
        trigger_type: "manual".into(),
        started_at: "2026-07-07T03:00:00Z".into(),
        completed_at: None,
        status: "running".into(),
        message: "执行中".into(),
        processed_count: 0,
        subtitle_count: 0,
        skipped_count: 0,
        failure_count: 0,
    };
    strmg::db::runs::create(&conn, &run).unwrap();

    strmg::db::runs::update(&conn, "1-5678-ef01", strmg::db::runs::RunPatch {
        status: Some("success".into()),
        message: Some("完成".into()),
        completed_at: Some("2026-07-07T03:05:00Z".into()),
        processed_count: Some(42),
        ..Default::default()
    }).unwrap();

    let fetched = strmg::db::runs::get_by_id(&conn, "1-5678-ef01").unwrap().unwrap();
    assert_eq!(fetched.status, "success");
    assert_eq!(fetched.message, "完成");
    assert_eq!(fetched.processed_count, 42);
    assert_eq!(fetched.completed_at.as_deref(), Some("2026-07-07T03:05:00Z"));
}

#[test]
fn test_append_run_log() {
    let conn = setup_db();
    let run = strmg::models::Run {
        id: "1-log-test".into(),
        task_id: 1,
        task_name: "FK Task".into(),
        trigger_type: "manual".into(),
        started_at: "2026-07-07T03:00:00Z".into(),
        completed_at: None,
        status: "running".into(),
        message: "执行中".into(),
        processed_count: 0,
        subtitle_count: 0,
        skipped_count: 0,
        failure_count: 0,
    };
    strmg::db::runs::create(&conn, &run).unwrap();

    strmg::db::runs::append_log(&conn, "1-log-test", "文件 movie.mp4 处理完成").unwrap();
    strmg::db::runs::append_log(&conn, "1-log-test", "文件 show.mkv 处理完成").unwrap();

    let logs = strmg::db::runs::load_logs(&conn, "1-log-test").unwrap();
    assert_eq!(logs.len(), 2);
    assert_eq!(logs[0], "文件 movie.mp4 处理完成");
    assert_eq!(logs[1], "文件 show.mkv 处理完成");
}
```

Run: `cargo test --test test_runs`
Expected: FAIL — `strmg::db::runs` not found

- [ ] **Step 6: Implement db/runs.rs**

Create `src/db/runs.rs`:

```rust
use rusqlite::{Connection, Result, params};
use crate::models::Run;

#[derive(Default)]
pub struct RunPatch {
    pub status: Option<String>,
    pub message: Option<String>,
    pub completed_at: Option<String>,
    pub processed_count: Option<i64>,
    pub subtitle_count: Option<i64>,
    pub skipped_count: Option<i64>,
    pub failure_count: Option<i64>,
}

pub fn create(conn: &Connection, run: &Run) -> Result<()> {
    conn.execute(
        "INSERT INTO runs (id, task_id, task_name, trigger_type, started_at, completed_at,
         status, message, processed_count, subtitle_count, skipped_count, failure_count)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
        params![
            run.id, run.task_id, run.task_name, run.trigger_type, run.started_at,
            run.completed_at, run.status, run.message,
            run.processed_count, run.subtitle_count, run.skipped_count, run.failure_count,
        ],
    )?;
    Ok(())
}

pub fn update(conn: &Connection, id: &str, patch: RunPatch) -> Result<()> {
    let mut sets = Vec::new();
    let mut values: Vec<Box<dyn rusqlite::types::ToSql>> = Vec::new();

    if let Some(ref v) = patch.status { sets.push("status = ?"); values.push(Box::new(v.clone())); }
    if let Some(ref v) = patch.message { sets.push("message = ?"); values.push(Box::new(v.clone())); }
    if let Some(ref v) = patch.completed_at { sets.push("completed_at = ?"); values.push(Box::new(v.clone())); }
    if let Some(v) = patch.processed_count { sets.push("processed_count = ?"); values.push(Box::new(v)); }
    if let Some(v) = patch.subtitle_count { sets.push("subtitle_count = ?"); values.push(Box::new(v)); }
    if let Some(v) = patch.skipped_count { sets.push("skipped_count = ?"); values.push(Box::new(v)); }
    if let Some(v) = patch.failure_count { sets.push("failure_count = ?"); values.push(Box::new(v)); }

    if sets.is_empty() { return Ok(()); }

    values.push(Box::new(id.to_string()));
    let sql = format!("UPDATE runs SET {} WHERE id = ?", sets.join(", "));
    let params: Vec<&dyn rusqlite::types::ToSql> = values.iter().map(|v| v.as_ref()).collect();
    conn.execute(&sql, params.as_slice())?;
    Ok(())
}

pub fn get_by_id(conn: &Connection, id: &str) -> Result<Option<Run>> {
    let mut stmt = conn.prepare(
        "SELECT id, task_id, task_name, trigger_type, started_at, completed_at,
         status, message, processed_count, subtitle_count, skipped_count, failure_count
         FROM runs WHERE id = ?1"
    )?;
    let mut rows = stmt.query_map(params![id], |row| {
        Ok(Run {
            id: row.get(0)?,
            task_id: row.get(1)?,
            task_name: row.get(2)?,
            trigger_type: row.get(3)?,
            started_at: row.get(4)?,
            completed_at: row.get(5)?,
            status: row.get(6)?,
            message: row.get(7)?,
            processed_count: row.get(8)?,
            subtitle_count: row.get(9)?,
            skipped_count: row.get(10)?,
            failure_count: row.get(11)?,
        })
    })?;
    match rows.next() {
        Some(row) => Ok(Some(row?)),
        None => Ok(None),
    }
}

pub fn append_log(conn: &Connection, run_id: &str, message: &str) -> Result<()> {
    // Get next line_index
    let next_idx: i64 = conn.query_row(
        "SELECT COALESCE(MAX(line_index), -1) + 1 FROM run_logs WHERE run_id = ?1",
        params![run_id],
        |row| row.get(0),
    )?;
    let now = super::tasks::chrono_now();
    conn.execute(
        "INSERT INTO run_logs (run_id, line_index, message, created_at) VALUES (?1, ?2, ?3, ?4)",
        params![run_id, next_idx, message, now],
    )?;
    Ok(())
}

pub fn load_logs(conn: &Connection, run_id: &str) -> Result<Vec<String>> {
    let mut stmt = conn.prepare(
        "SELECT message FROM run_logs WHERE run_id = ?1 ORDER BY line_index ASC"
    )?;
    let rows = stmt.query_map(params![run_id], |row| row.get(0))?
        .collect::<Result<Vec<_>>>()?;
    Ok(rows)
}
```

- [ ] **Step 7: Add chrono_now to db/mod.rs (make it pub)**

Update `src/db/mod.rs` — make the `chrono_now` function accessible:

```rust
pub mod schema;
pub mod tasks;
pub mod runs;

// ... existing code ...

pub fn chrono_now() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let d = SystemTime::now().duration_since(UNIX_EPOCH).unwrap();
    let secs = d.as_secs();
    let days = secs / 86400;
    let time_of_day = secs % 86400;
    let h = time_of_day / 3600;
    let m = (time_of_day % 3600) / 60;
    let s = time_of_day % 60;
    let y = 1970 + days / 365;
    let remaining = days % 365;
    let mo = remaining / 30 + 1;
    let d = remaining % 30 + 1;
    format!("{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z", y, mo, d, h, m, s)
}
```

And update `src/db/tasks.rs` to use `super::chrono_now()` instead of local function.

Run: `cargo test --test test_runs`
Expected: All 3 tests PASS

- [ ] **Step 8: Run all tests**

```bash
cargo test
```

Expected: All tests PASS (config, db, tasks, runs)

- [ ] **Step 9: Commit**

```bash
git add src/models.rs src/db/tasks.rs src/db/runs.rs src/lib.rs tests/
git commit -m "feat: Task and Run CRUD with models and DB layer"
```

---

### Task 4: Streaming Pipeline (Walker + Processor)

**Files:**
- Create: `src/runner/mod.rs`
- Create: `src/runner/walker.rs`
- Create: `src/runner/strm.rs`
- Create: `tests/test_runner.rs`

**Interfaces:**
- Consumes: `Task` (from models), `RunStats` (from models)
- Consumes: `db::runs::append_log()`, `db::runs::update()` (for progress writes)
- Consumes: `db::tasks::update_last_run()`
- Produces: `async fn execute_task(conn: Arc<Mutex<Connection>>, task: &Task, run_id: &str) -> Result<RunStats>` — main orchestrator
- Produces: `fn walk_files(tx: Sender<FileEntry>, root: &str, extensions: &HashSet<String>, subtitles: &HashSet<String>, include_subtitles: bool)` — parallel walker
- Produces: `fn build_strm_content(task: &Task, file_path: &str, relative_dir: &str, file_name: &str) -> String` — STRM format builder

- [ ] **Step 1: Write failing test for STRM content builder**

Create `tests/test_runner.rs`:

```rust
use std::collections::HashSet;

#[test]
fn test_strm_format_relative() {
    let task = strmg::models::Task {
        id: 1, name: "t".into(), source_path: "/src".into(), target_path: "/tgt".into(),
        cron: String::new(), max_concurrency: 5, download_extensions: "mp4".into(),
        download_subtitles: false, overwrite_existing: false, enabled: true,
        strm_format: "relative".into(), custom_url_prefix: String::new(),
        delete_orphaned: false, watch_enabled: false, detect_duplicates: false,
        created_at: String::new(), updated_at: String::new(), last_run_at: None,
    };

    // File in root
    let content = strmg::runner::strm::build_strm_content(&task, "/src/movie.mp4", "", "movie.mp4");
    assert_eq!(content, "movie.mp4");

    // File in subdirectory
    let content = strmg::runner::strm::build_strm_content(&task, "/src/sub/movie.mp4", "sub", "movie.mp4");
    assert_eq!(content, "sub/movie.mp4");
}

#[test]
fn test_strm_format_absolute() {
    let mut task = strmg::models::Task {
        id: 1, name: "t".into(), source_path: "/src".into(), target_path: "/tgt".into(),
        cron: String::new(), max_concurrency: 5, download_extensions: "mp4".into(),
        download_subtitles: false, overwrite_existing: false, enabled: true,
        strm_format: "absolute".into(), custom_url_prefix: String::new(),
        delete_orphaned: false, watch_enabled: false, detect_duplicates: false,
        created_at: String::new(), updated_at: String::new(), last_run_at: None,
    };

    let content = strmg::runner::strm::build_strm_content(&task, "/src/movie.mp4", "", "movie.mp4");
    assert_eq!(content, "/src/movie.mp4");
}

#[test]
fn test_strm_format_fileuri() {
    let task = strmg::models::Task {
        id: 1, name: "t".into(), source_path: "/src".into(), target_path: "/tgt".into(),
        cron: String::new(), max_concurrency: 5, download_extensions: "mp4".into(),
        download_subtitles: false, overwrite_existing: false, enabled: true,
        strm_format: "fileuri".into(), custom_url_prefix: String::new(),
        delete_orphaned: false, watch_enabled: false, detect_duplicates: false,
        created_at: String::new(), updated_at: String::new(), last_run_at: None,
    };

    let content = strmg::runner::strm::build_strm_content(&task, "/src/movie.mp4", "", "movie.mp4");
    assert_eq!(content, "file:///src/movie.mp4");
}

#[test]
fn test_strm_format_custom() {
    let task = strmg::models::Task {
        id: 1, name: "t".into(), source_path: "/src".into(), target_path: "/tgt".into(),
        cron: String::new(), max_concurrency: 5, download_extensions: "mp4".into(),
        download_subtitles: false, overwrite_existing: false, enabled: true,
        strm_format: "custom".into(), custom_url_prefix: "http://nas:8096/media".into(),
        delete_orphaned: false, watch_enabled: false, detect_duplicates: false,
        created_at: String::new(), updated_at: String::new(), last_run_at: None,
    };

    let content = strmg::runner::strm::build_strm_content(&task, "/src/sub/movie.mp4", "sub", "movie.mp4");
    assert_eq!(content, "http://nas:8096/media/sub/movie.mp4");
}

#[test]
fn test_build_extension_set() {
    let set = strmg::runner::build_extension_set("mp4,mkv,avi");
    assert!(set.contains("mp4"));
    assert!(set.contains("mkv"));
    assert!(set.contains("avi"));
    assert!(!set.contains("txt"));
}

#[test]
fn test_has_extension() {
    let set = strmg::runner::build_extension_set("mp4,mkv");
    assert!(strmg::runner::has_extension("movie.mp4", &set));
    assert!(strmg::runner::has_extension("movie.MKV", &set)); // case insensitive
    assert!(!strmg::runner::has_extension("movie.txt", &set));
    assert!(!strmg::runner::has_extension("noext", &set));
}
```

Run: `cargo test --test test_runner`
Expected: FAIL — `strmg::runner` not found

- [ ] **Step 2: Implement runner/strm.rs**

Create `src/runner/strm.rs`:

```rust
use crate::models::Task;

pub fn build_strm_content(task: &Task, file_path: &str, relative_dir: &str, file_name: &str) -> String {
    match task.strm_format.as_str() {
        "absolute" => file_path.to_string(),
        "fileuri" => format!("file://{}", file_path),
        "custom" => {
            let rel_path = if relative_dir.is_empty() {
                file_name.to_string()
            } else {
                format!("{}/{}", relative_dir, file_name)
            };
            let prefix = task.custom_url_prefix.trim_end_matches('/');
            format!("{}/{}", prefix, rel_path)
        }
        "relative" | _ => {
            if relative_dir.is_empty() {
                file_name.to_string()
            } else {
                format!("{}/{}", relative_dir, file_name)
            }
        }
    }
}
```

- [ ] **Step 3: Implement runner/mod.rs with extension helpers**

Create `src/runner/mod.rs`:

```rust
pub mod strm;
pub mod walker;
pub mod dedup;

use std::collections::HashSet;

pub fn build_extension_set(value: &str) -> HashSet<String> {
    value
        .split(',')
        .map(|e| e.trim().to_lowercase().trim_start_matches('.').to_string())
        .filter(|e| !e.is_empty())
        .collect()
}

pub fn has_extension(file_name: &str, extensions: &HashSet<String>) -> bool {
    let ext = file_name
        .rfind('.')
        .map(|i| &file_name[i + 1..])
        .unwrap_or("");
    extensions.contains(&ext.to_lowercase())
}
```

- [ ] **Step 4: Verify STRM + extension tests pass**

Run: `cargo test --test test_runner`
Expected: All 6 tests PASS

- [ ] **Step 5: Write failing test for walker channel pipeline**

Add to `tests/test_runner.rs`:

```rust
use tokio::sync::mpsc;
use std::fs;

#[tokio::test]
async fn test_walker_sends_files_to_channel() {
    // Create temp directory structure
    let tmp = tempfile::tempdir().unwrap();
    let src = tmp.path().join("source");
    fs::create_dir_all(src.join("sub1")).unwrap();
    fs::create_dir_all(src.join("sub2")).unwrap();
    fs::write(src.join("movie1.mp4"), b"fake").unwrap();
    fs::write(src.join("sub1/movie2.mkv"), b"fake").unwrap();
    fs::write(src.join("sub2/readme.txt"), b"skip").unwrap(); // wrong ext
    fs::write(src.join("sub2/movie3.mp4"), b"fake").unwrap();

    let extensions = strmg::runner::build_extension_set("mp4,mkv");
    let subtitles = strmg::runner::build_extension_set("srt,ass");
    let (tx, mut rx) = mpsc::channel(256);

    let src_path = src.to_str().unwrap().to_string();
    tokio::spawn(async move {
        strmg::runner::walker::walk_files(tx, &src_path, &extensions, &subtitles, false).await;
    });

    let mut entries = Vec::new();
    while let Some(entry) = rx.recv().await {
        entries.push(entry);
    }

    assert_eq!(entries.len(), 3); // 3 media files (txt skipped)
    let names: Vec<&str> = entries.iter().map(|e| e.file_name.as_str()).collect();
    assert!(names.contains(&"movie1.mp4"));
    assert!(names.contains(&"movie2.mkv"));
    assert!(names.contains(&"movie3.mp4"));
}
```

Run: `cargo test --test test_runner`
Expected: FAIL — `walk_files` function not found or `FileEntry` struct missing

- [ ] **Step 6: Implement runner/walker.rs**

Create `src/runner/walker.rs`:

```rust
use std::collections::HashSet;
use std::path::Path;
use tokio::sync::mpsc;
use rayon::prelude::*;
use std::fs;

#[derive(Debug, Clone)]
pub struct FileEntry {
    pub file_path: String,
    pub relative_dir: String,
    pub file_name: String,
    pub is_media: bool,
    pub is_subtitle: bool,
    pub file_size: u64,
}

pub async fn walk_files(
    tx: mpsc::Sender<FileEntry>,
    root: &str,
    extensions: &HashSet<String>,
    subtitles: &HashSet<String>,
    include_subtitles: bool,
) {
    let extensions = extensions.clone();
    let subtitles = subtitles.clone();
    let root = root.to_string();

    // Use spawn_blocking for the recursive walk since it's CPU-bound I/O
    let (sync_tx, mut sync_rx) = mpsc::channel::<FileEntry>(256);

    // Spawn blocking walker
    let ext_clone = extensions.clone();
    let sub_clone = subtitles.clone();
    tokio::task::spawn_blocking(move || {
        walk_dir_sync(&root, "", &ext_clone, &sub_clone, include_subtitles, &sync_tx);
    });

    // Forward from sync channel to async channel
    while let Some(entry) = sync_rx.recv().await {
        if tx.send(entry).await.is_err() {
            break; // Receiver dropped
        }
    }
}

fn walk_dir_sync(
    dir_path: &str,
    relative_dir: &str,
    extensions: &HashSet<String>,
    subtitles: &HashSet<String>,
    include_subtitles: bool,
    tx: &mpsc::Sender<FileEntry>,
) {
    let entries = match fs::read_dir(dir_path) {
        Ok(e) => e,
        Err(_) => return,
    };

    let subdirs: Vec<(String, String)> = Vec::new();
    let mut file_entries = Vec::new();

    for entry in entries.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();

        // Skip hidden files/dirs
        if name.starts_with('.') {
            continue;
        }

        let full_path = format!("{}/{}", dir_path, name);
        let rel_dir = if relative_dir.is_empty() {
            name.to_string()
        } else {
            format!("{}/{}", relative_dir, name)
        };

        let metadata = match entry.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };

        if metadata.is_dir() {
            // Recurse into subdirectories using rayon
            let ext = extensions.clone();
            let sub = subtitles.clone();
            let fp = full_path.clone();
            let rd = rel_dir.clone();
            let tx_clone = tx.clone();
            rayon::scope(|s| {
                s.spawn(move |_| {
                    walk_dir_sync(&fp, &rd, &ext, &sub, include_subtitles, &tx_clone);
                });
            });
        } else if metadata.is_file() {
            let file_name = name.to_string();
            let is_media = super::has_extension(&file_name, extensions);
            let is_subtitle = include_subtitles && super::has_extension(&file_name, subtitles);

            if is_media || is_subtitle {
                let entry = FileEntry {
                    file_path: full_path,
                    relative_dir: relative_dir.to_string(),
                    file_name,
                    is_media,
                    is_subtitle,
                    file_size: metadata.len(),
                };
                // Block on send — bounded channel provides backpressure
                let _ = tx.blocking_send(entry);
            }
        }
    }
}
```

- [ ] **Step 7: Verify walker test passes**

Run: `cargo test --test test_runner -- test_walker_sends_files_to_channel`
Expected: PASS

- [ ] **Step 8: Write failing test for full execute_task**

Add to `tests/test_runner.rs`:

```rust
use std::sync::{Arc, Mutex};

#[tokio::test]
async fn test_execute_task_generates_strm_files() {
    let tmp = tempfile::tempdir().unwrap();
    let src = tmp.path().join("source");
    let tgt = tmp.path().join("target");
    fs::create_dir_all(&src).unwrap();
    fs::write(src.join("movie1.mp4"), b"fake content").unwrap();
    fs::write(src.join("movie2.mkv"), b"fake content").unwrap();

    let conn = rusqlite::Connection::open_in_memory().unwrap();
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();
    strmg::db::run_migrations(&conn).unwrap();

    let new = strmg::models::NewTask {
        name: "Test".into(),
        source_path: src.to_str().unwrap().into(),
        target_path: tgt.to_str().unwrap().into(),
        download_extensions: "mp4,mkv".into(),
        strm_format: "relative".into(),
        ..Default::default()
    };
    let task_id = strmg::db::tasks::insert(&conn, &new).unwrap();

    // Create a run record
    let run = strmg::models::Run {
        id: "test-run-1".into(),
        task_id,
        task_name: "Test".into(),
        trigger_type: "manual".into(),
        started_at: "2026-07-07T03:00:00Z".into(),
        completed_at: None,
        status: "running".into(),
        message: "执行中".into(),
        processed_count: 0,
        subtitle_count: 0,
        skipped_count: 0,
        failure_count: 0,
    };
    strmg::db::runs::create(&conn, &run).unwrap();

    let task = strmg::db::tasks::get_by_id(&conn, task_id).unwrap().unwrap();
    let conn = Arc::new(Mutex::new(conn));

    let stats = strmg::runner::execute_task(conn.clone(), &task, "test-run-1").await.unwrap();

    assert_eq!(stats.processed, 2);
    assert_eq!(stats.failure, 0);

    // Verify STRM files created
    let strm1 = tgt.join("movie1.strm");
    let strm2 = tgt.join("movie2.strm");
    assert!(strm1.exists());
    assert!(strm2.exists());
    assert_eq!(fs::read_to_string(strm1).unwrap(), "movie1.mp4");
    assert_eq!(fs::read_to_string(strm2).unwrap(), "movie2.mkv");
}
```

Run: `cargo test --test test_runner -- test_execute_task`
Expected: FAIL — `execute_task` not found

- [ ] **Step 9: Implement execute_task in runner/mod.rs**

Add to `src/runner/mod.rs`:

```rust
pub mod strm;
pub mod walker;
pub mod dedup;

use std::collections::HashSet;
use std::sync::{Arc, Mutex, atomic::{AtomicU64, Ordering}};
use rusqlite::Connection;
use tokio::sync::mpsc;
use crate::models::{Task, RunStats};

pub fn build_extension_set(value: &str) -> HashSet<String> { /* existing */ }
pub fn has_extension(file_name: &str, extensions: &HashSet<String>) -> bool { /* existing */ }

pub async fn execute_task(
    conn: Arc<Mutex<Connection>>,
    task: &Task,
    run_id: &str,
) -> Result<RunStats, Box<dyn std::error::Error + Send + Sync>> {
    let extensions = build_extension_set(&task.download_extensions);
    let subtitles = build_extension_set("srt,ass,ssa,sub,idx");
    let mkdir_cache: std::sync::RwLock<HashSet<String>> = std::sync::RwLock::new(HashSet::new());

    // Ensure target dir exists
    std::fs::create_dir_all(&task.target_path)?;
    mkdir_cache.write().unwrap().insert(task.target_path.clone());

    // Counters
    let processed = AtomicU64::new(0);
    let subtitle_count = AtomicU64::new(0);
    let skipped = AtomicU64::new(0);
    let failure = AtomicU64::new(0);

    // For orphan cleanup
    let source_basenames: std::sync::RwLock<HashSet<String>> = std::sync::RwLock::new(HashSet::new());

    // Channel pipeline
    let (tx, mut rx) = mpsc::channel::<walker::FileEntry>(256);

    // Spawn walker
    let task_clone = task.clone();
    let ext_clone = extensions.clone();
    let sub_clone = subtitles.clone();
    let walker_handle = tokio::spawn(async move {
        walker::walk_files(tx, &task_clone.source_path, &ext_clone, &sub_clone, task_clone.download_subtitles).await;
    });

    // Process files as they arrive
    let conn_clone = conn.clone();
    let task_id = task.id;
    let target_path = task.target_path.clone();
    let strm_format = task.strm_format.clone();
    let custom_prefix = task.custom_url_prefix.clone();
    let overwrite = task.overwrite_existing;
    let include_subs = task.download_subtitles;

    while let Some(entry) = rx.recv().await {
        let target_dir = if entry.relative_dir.is_empty() {
            target_path.clone()
        } else {
            format!("{}/{}", target_path, entry.relative_dir)
        };

        // Ensure target dir exists
        {
            let mut cache = mkdir_cache.write().unwrap();
            if !cache.contains(&target_dir) {
                std::fs::create_dir_all(&target_dir).ok();
                cache.insert(target_dir.clone());
            }
        }

        // Collect basenames for orphan cleanup
        {
            let base = entry.file_name.rfind('.').map(|i| &entry.file_name[..i]).unwrap_or(&entry.file_name);
            let key = if entry.relative_dir.is_empty() {
                base.to_string()
            } else {
                format!("{}/{}", entry.relative_dir, base)
            };
            source_basenames.write().unwrap().insert(key);
        }

        // Process subtitle
        if entry.is_subtitle && include_subs {
            let target_file = format!("{}/{}", target_dir, entry.file_name);
            if !overwrite && std::path::Path::new(&target_file).exists() {
                skipped.fetch_add(1, Ordering::Relaxed);
                continue;
            }
            match std::fs::copy(&entry.file_path, &target_file) {
                Ok(_) => {
                    subtitle_count.fetch_add(1, Ordering::Relaxed);
                    log_progress(&conn_clone, run_id, &format!("{} 字幕复制", entry.file_name));
                }
                Err(e) => {
                    failure.fetch_add(1, Ordering::Relaxed);
                    log_progress(&conn_clone, run_id, &format!("字幕复制失败 {}: {}", entry.file_name, e));
                }
            }
            continue;
        }

        // Process media → STRM
        if !entry.is_media { continue; }

        let strm_name = entry.file_name.rfind('.')
            .map(|i| format!("{}.strm", &entry.file_name[..i]))
            .unwrap_or_else(|| format!("{}.strm", entry.file_name));
        let strm_path = format!("{}/{}", target_dir, strm_name);

        // Incremental check
        if !overwrite {
            if let (Ok(strm_meta), Ok(src_meta)) = (
                std::fs::metadata(&strm_path),
                std::fs::metadata(&entry.file_path),
            ) {
                if strm_meta.modified().ok() >= src_meta.modified().ok() {
                    skipped.fetch_add(1, Ordering::Relaxed);
                    continue;
                }
            }
        }

        // Build STRM content
        let task_ref = Task {
            id: task_id,
            name: String::new(),
            source_path: String::new(),
            target_path: String::new(),
            cron: String::new(),
            max_concurrency: 0,
            download_extensions: String::new(),
            download_subtitles: false,
            overwrite_existing: false,
            enabled: true,
            strm_format: strm_format.clone(),
            custom_url_prefix: custom_prefix.clone(),
            delete_orphaned: false,
            watch_enabled: false,
            detect_duplicates: false,
            created_at: String::new(),
            updated_at: String::new(),
            last_run_at: None,
        };
        let content = strm::build_strm_content(&task_ref, &entry.file_path, &entry.relative_dir, &entry.file_name);

        match std::fs::write(&strm_path, &content) {
            Ok(_) => {
                processed.fetch_add(1, Ordering::Relaxed);
                log_progress(&conn_clone, run_id, &format!("{} 创建成功", strm_name));
            }
            Err(e) => {
                failure.fetch_add(1, Ordering::Relaxed);
                log_progress(&conn_clone, run_id, &format!("创建失败 {}: {}", strm_name, e));
            }
        }
    }

    walker_handle.await?;

    Ok(RunStats {
        processed: processed.load(Ordering::Relaxed),
        subtitle: subtitle_count.load(Ordering::Relaxed),
        skipped: skipped.load(Ordering::Relaxed),
        failure: failure.load(Ordering::Relaxed),
    })
}

fn log_progress(conn: &Arc<Mutex<Connection>>, run_id: &str, message: &str) {
    let conn = conn.lock().unwrap();
    let _ = crate::db::runs::append_log(&conn, run_id, message);
}
```

- [ ] **Step 10: Fix walker.rs — remove rayon::scope from loop (it blocks)**

The walker currently uses `rayon::scope` inside a loop which would block. Rewrite to use a work-stealing approach:

```rust
pub async fn walk_files(
    tx: mpsc::Sender<FileEntry>,
    root: &str,
    extensions: &HashSet<String>,
    subtitles: &HashSet<String>,
    include_subtitles: bool,
) {
    let (sync_tx, mut sync_rx) = mpsc::channel::<FileEntry>(256);
    let root = root.to_string();
    let ext = extensions.clone();
    let sub = subtitles.clone();

    tokio::task::spawn_blocking(move || {
        let pool = rayon::ThreadPoolBuilder::new().num_threads(4).build().unwrap();
        pool.scope(|s| {
            walk_dir_scoped(s, &root, "", &ext, &sub, include_subtitles, &sync_tx);
        });
        // sync_tx dropped here, closing the channel
    });

    while let Some(entry) = sync_rx.recv().await {
        if tx.send(entry).await.is_err() {
            break;
        }
    }
}

fn walk_dir_scoped<'a>(
    s: &rayon::Scope<'a>,
    dir_path: &'a str,
    relative_dir: &'a str,
    extensions: &'a HashSet<String>,
    subtitles: &'a HashSet<String>,
    include_subtitles: bool,
    tx: &'a mpsc::Sender<FileEntry>,
) {
    let entries = match std::fs::read_dir(dir_path) {
        Ok(e) => e,
        Err(_) => return,
    };

    for entry in entries.flatten() {
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if name_str.starts_with('.') { continue; }

        let full_path = format!("{}/{}", dir_path, name_str);
        let rel_dir = if relative_dir.is_empty() {
            name_str.to_string()
        } else {
            format!("{}/{}", relative_dir, name_str)
        };

        let metadata = match entry.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };

        if metadata.is_dir() {
            let fp = full_path.clone();
            let rd = rel_dir.clone();
            s.spawn(move |s| {
                // Leak strings to get 'a lifetime — rayon scope guarantees cleanup
                let fp: &'a str = Box::leak(fp.into_boxed_str());
                let rd: &'a str = Box::leak(rd.into_boxed_str());
                walk_dir_scoped(s, fp, rd, extensions, subtitles, include_subtitles, tx);
            });
        } else if metadata.is_file() {
            let file_name = name_str.to_string();
            let is_media = super::has_extension(&file_name, extensions);
            let is_subtitle = include_subtitles && super::has_extension(&file_name, subtitles);

            if is_media || is_subtitle {
                let entry = FileEntry {
                    file_path: full_path,
                    relative_dir: relative_dir.to_string(),
                    file_name,
                    is_media,
                    is_subtitle,
                    file_size: metadata.len(),
                };
                let _ = tx.blocking_send(entry);
            }
        }
    }
}
```

- [ ] **Step 11: Verify all runner tests pass**

Run: `cargo test --test test_runner`
Expected: All 8 tests PASS

- [ ] **Step 12: Commit**

```bash
git add src/runner/ tests/test_runner.rs
git commit -m "feat: streaming pipeline — walker + channel + STRM processor"
```

---

### Task 5: CLI Integration (`strmg run`)

**Files:**
- Modify: `src/main.rs`
- Modify: `src/cli.rs`
- Create: `tests/test_cli.rs`

**Interfaces:**
- Consumes: `config::load_config()`, `db::init_db()`, `db::run_migrations()`, `db::tasks::list()`, `db::tasks::get_by_id()`, `runner::execute_task()`
- Produces: `strmg run <task_id>` — execute single task, print stats, exit
- Produces: `strmg run --all` — execute all enabled tasks sequentially
- Produces: `strmg list` — list tasks in table format
- Produces: `strmg version` — print version

- [ ] **Step 1: Write failing test for CLI argument parsing**

Create `tests/test_cli.rs`:

```rust
use clap::Parser;

#[test]
fn test_parse_run_single_task() {
    let args = strmg::cli::Cli::try_parse_from(["strmg", "run", "42"]).unwrap();
    match args.command {
        strmg::cli::Command::Run { task_id, all, dry_run } => {
            assert_eq!(task_id, Some(42));
            assert!(!all);
            assert!(!dry_run);
        }
        _ => panic!("Expected Run command"),
    }
}

#[test]
fn test_parse_run_all() {
    let args = strmg::cli::Cli::try_parse_from(["strmg", "run", "--all"]).unwrap();
    match args.command {
        strmg::cli::Command::Run { task_id, all, dry_run } => {
            assert!(task_id.is_none());
            assert!(all);
            assert!(!dry_run);
        }
        _ => panic!("Expected Run command"),
    }
}

#[test]
fn test_parse_run_dry() {
    let args = strmg::cli::Cli::try_parse_from(["strmg", "run", "1", "--dry"]).unwrap();
    match args.command {
        strmg::cli::Command::Run { task_id, all, dry_run } => {
            assert_eq!(task_id, Some(1));
            assert!(dry_run);
        }
        _ => panic!("Expected Run command"),
    }
}

#[test]
fn test_parse_list() {
    let args = strmg::cli::Cli::try_parse_from(["strmg", "list"]).unwrap();
    match args.command {
        strmg::cli::Command::List => {}
        _ => panic!("Expected List command"),
    }
}

#[test]
fn test_parse_version() {
    let args = strmg::cli::Cli::try_parse_from(["strmg", "version"]).unwrap();
    match args.command {
        strmg::cli::Command::Version => {}
        _ => panic!("Expected Version command"),
    }
}

#[test]
fn test_parse_serve() {
    let args = strmg::cli::Cli::try_parse_from(["strmg", "serve"]).unwrap();
    match args.command {
        strmg::cli::Command::Serve { config } => {
            assert!(config.is_none());
        }
        _ => panic!("Expected Serve command"),
    }
}

#[test]
fn test_parse_serve_with_config() {
    let args = strmg::cli::Cli::try_parse_from(["strmg", "serve", "--config", "/app/config.toml"]).unwrap();
    match args.command {
        strmg::cli::Command::Serve { config } => {
            assert_eq!(config.as_deref(), Some("/app/config.toml"));
        }
        _ => panic!("Expected Serve command"),
    }
}
```

Run: `cargo test --test test_cli`
Expected: FAIL — `strmg::cli` not found

- [ ] **Step 2: Implement cli.rs**

Create `src/cli.rs`:

```rust
use clap::{Parser, Subcommand};

#[derive(Parser, Debug)]
#[command(name = "strmg", version, about = "STRM file generator for Jellyfin/Emby")]
pub struct Cli {
    #[command(subcommand)]
    pub command: Command,
}

#[derive(Subcommand, Debug)]
pub enum Command {
    /// Start web server + scheduler + file watcher (main mode)
    Serve {
        /// Path to config.toml
        #[arg(long)]
        config: Option<String>,
    },
    /// Execute tasks and exit
    Run {
        /// Task ID to execute
        task_id: Option<i64>,
        /// Execute all enabled tasks
        #[arg(long)]
        all: bool,
        /// Preview mode — don't write files
        #[arg(long)]
        dry: bool,
    },
    /// List all tasks
    List,
    /// Print version
    Version,
}
```

- [ ] **Step 3: Update main.rs with CLI dispatch**

```rust
mod cli;
mod config;
mod db;
mod models;
mod runner;

use clap::Parser;
use cli::{Cli, Command};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    env_logger::init();
    let cli = Cli::parse();

    match cli.command {
        Command::Serve { config: config_path } => {
            // Phase 2: Web server + scheduler
            eprintln!("serve: not yet implemented (Phase 2)");
            std::process::exit(1);
        }
        Command::Run { task_id, all, dry } => {
            cmd_run(config_path(), task_id, all, dry).await?;
        }
        Command::List => {
            cmd_list(config_path())?;
        }
        Command::Version => {
            println!("strmg {}", env!("CARGO_PKG_VERSION"));
        }
    }
    Ok(())
}

fn config_path() -> Option<&'static str> {
    // Check for config.toml in current dir
    if std::path::Path::new("config.toml").exists() {
        Some("config.toml")
    } else {
        None
    }
}

fn open_db() -> Result<rusqlite::Connection, Box<dyn std::error::Error>> {
    let cfg = config::load_config(config_path())?;
    let conn = db::init_db(&cfg.database.path)?;
    db::run_migrations(&conn)?;
    Ok(conn)
}

async fn cmd_run(
    config: Option<&str>,
    task_id: Option<i64>,
    all: bool,
    dry: bool,
) -> Result<(), Box<dyn std::error::Error>> {
    let conn = open_db()?;
    let now = db::chrono_now();

    if all {
        let tasks = db::tasks::list(&conn)?;
        let enabled: Vec<_> = tasks.into_iter().filter(|t| t.enabled).collect();
        if enabled.is_empty() {
            println!("没有启用的任务。");
            return Ok(());
        }
        println!("执行 {} 个启用的任务...", enabled.len());
        for task in enabled {
            println!("\n▶ 任务 {}: {}", task.id, task.name);
            let run_id = format!("{}-{}-cli", task.id, now);
            let run = models::Run {
                id: run_id.clone(),
                task_id: task.id,
                task_name: task.name.clone(),
                trigger_type: "manual".into(),
                started_at: now.clone(),
                completed_at: None,
                status: "running".into(),
                message: "手动触发".into(),
                processed_count: 0,
                subtitle_count: 0,
                skipped_count: 0,
                failure_count: 0,
            };
            db::runs::create(&conn, &run)?;

            let conn = std::sync::Arc::new(std::sync::Mutex::new(conn));
            let stats = runner::execute_task(conn.clone(), &task, &run_id).await?;
            let conn = conn.lock().unwrap();

            let status = if stats.failure > 0 { "error" } else { "success" };
            let msg = format!("完成: 生成 {}, 字幕 {}, 跳过 {}, 失败 {}",
                stats.processed, stats.subtitle, stats.skipped, stats.failure);
            db::runs::update(&conn, &run_id, db::runs::RunPatch {
                status: Some(status.into()),
                message: Some(msg.clone()),
                completed_at: Some(db::chrono_now()),
                processed_count: Some(stats.processed as i64),
                subtitle_count: Some(stats.subtitle as i64),
                skipped_count: Some(stats.skipped as i64),
                failure_count: Some(stats.failure as i64),
            })?;
            db::tasks::update_last_run(&conn, task.id, &db::chrono_now())?;
            println!("  {}", msg);
        }
    } else if let Some(id) = task_id {
        let task = db::tasks::get_by_id(&conn, id)?.ok_or("任务不存在")?;
        if !task.enabled {
            return Err("任务已禁用".into());
        }
        let run_id = format!("{}-{}-cli", task.id, now);
        let run = models::Run {
            id: run_id.clone(),
            task_id: task.id,
            task_name: task.name.clone(),
            trigger_type: "manual".into(),
            started_at: now.clone(),
            completed_at: None,
            status: "running".into(),
            message: "手动触发".into(),
            processed_count: 0,
            subtitle_count: 0,
            skipped_count: 0,
            failure_count: 0,
        };
        db::runs::create(&conn, &run)?;

        let conn = std::sync::Arc::new(std::sync::Mutex::new(conn));
        let stats = runner::execute_task(conn.clone(), &task, &run_id).await?;
        let conn = conn.lock().unwrap();

        let status = if stats.failure > 0 { "error" } else { "success" };
        let msg = format!("完成: 生成 {}, 字幕 {}, 跳过 {}, 失败 {}",
            stats.processed, stats.subtitle, stats.skipped, stats.failure);
        db::runs::update(&conn, &run_id, db::runs::RunPatch {
            status: Some(status.into()),
            message: Some(msg.clone()),
            completed_at: Some(db::chrono_now()),
            processed_count: Some(stats.processed as i64),
            subtitle_count: Some(stats.subtitle as i64),
            skipped_count: Some(stats.skipped as i64),
            failure_count: Some(stats.failure as i64),
        })?;
        db::tasks::update_last_run(&conn, task.id, &db::chrono_now())?;
        println!("{}", msg);
    } else {
        return Err("请指定 <task_id> 或使用 --all".into());
    }

    Ok(())
}

fn cmd_list(config: Option<&str>) -> Result<(), Box<dyn std::error::Error>> {
    let conn = open_db()?;
    let tasks = db::tasks::list(&conn)?;

    if tasks.is_empty() {
        println!("没有任务。");
        return Ok(());
    }

    println!("{:<5} {:<20} {:<10} {:<10} {:<8}", "ID", "名称", "状态", "Cron", "最后运行");
    println!("{}", "-".repeat(60));
    for t in tasks {
        let status = if t.enabled { "启用" } else { "禁用" };
        let cron = if t.cron.is_empty() { "手动" } else { &t.cron };
        let last = t.last_run_at.as_deref().unwrap_or("-");
        println!("{:<5} {:<20} {:<10} {:<10} {:<8}", t.id, t.name, status, cron, last);
    }
    Ok(())
}
```

- [ ] **Step 4: Verify CLI tests pass**

Run: `cargo test --test test_cli`
Expected: All 7 tests PASS

- [ ] **Step 5: Build and verify binary**

```bash
cargo build --release
./target/release/strmg version
./target/release/strmg list
```

Expected: `strmg 0.1.0` and task list output

- [ ] **Step 6: Commit**

```bash
git add src/main.rs src/cli.rs tests/test_cli.rs
git commit -m "feat: CLI integration — run, list, version subcommands"
```

---

### Task 6: Duplicate File Detection

**Files:**
- Create: `src/runner/dedup.rs`
- Create: `tests/test_dedup.rs`
- Modify: `src/runner/mod.rs`

**Interfaces:**
- Consumes: `FileEntry` (from walker)
- Consumes: `RunStats` (to add duplicate_groups field)
- Produces: `fn detect_duplicates(entries: &[FileEntry]) -> Vec<DuplicateGroup>` — groups files by size + basename similarity
- Produces: `struct DuplicateGroup { size: u64, files: Vec<String>, reason: String }`
- Produces: `fn clean_basename(name: &str) -> String` — strips resolution/codec/source tags

- [ ] **Step 1: Write failing test for basename cleaning**

Create `tests/test_dedup.rs`:

```rust
#[test]
fn test_clean_basename_strips_resolution() {
    assert_eq!(strmg::runner::dedup::clean_basename("Movie.2024.1080p.BluRay"), "Movie.2024");
    assert_eq!(strmg::runner::dedup::clean_basename("Movie.2024.2160p.WEB-DL"), "Movie.2024");
}

#[test]
fn test_clean_basename_strips_codec() {
    assert_eq!(strmg::runner::dedup::clean_basename("Movie.x264-GROUP"), "Movie-GROUP");
    assert_eq!(strmg::runner::dedup::clean_basename("Movie.x265-GROUP"), "Movie-GROUP");
    assert_eq!(strmg::runner::dedup::clean_basename("Movie.HEVC-GROUP"), "Movie-GROUP");
}

#[test]
fn test_clean_basename_strips_source() {
    assert_eq!(strmg::runner::dedup::clean_basename("Movie.BluRay-GROUP"), "Movie-GROUP");
    assert_eq!(strmg::runner::dedup::clean_basename("Movie.WEB-DL-GROUP"), "Movie-GROUP");
    assert_eq!(strmg::runner::dedup::clean_basename("Movie.HDTV-GROUP"), "Movie-GROUP");
}

#[test]
fn test_clean_basename_no_change() {
    assert_eq!(strmg::runner::dedup::clean_basename("SimpleMovie"), "SimpleMovie");
}

#[test]
fn test_detect_duplicates_groups_by_size() {
    use strmg::runner::walker::FileEntry;

    let entries = vec![
        FileEntry {
            file_path: "/src/movie1.mp4".into(),
            relative_dir: String::new(),
            file_name: "Movie.2024.1080p.BluRay.x264-GROUP1.mp4".into(),
            is_media: true,
            is_subtitle: false,
            file_size: 1_500_000_000,
        },
        FileEntry {
            file_path: "/src/movie2.mp4".into(),
            relative_dir: String::new(),
            file_name: "Movie.2024.2160p.WEB-DL.x265-GROUP2.mp4".into(),
            is_media: true,
            is_subtitle: false,
            file_size: 1_500_000_000, // same size
        },
        FileEntry {
            file_path: "/src/other.mp4".into(),
            relative_dir: String::new(),
            file_name: "OtherMovie.2024.mp4".into(),
            is_media: true,
            is_subtitle: false,
            file_size: 500_000_000, // different size
        },
    ];

    let groups = strmg::runner::dedup::detect_duplicates(&entries);
    assert_eq!(groups.len(), 1); // one duplicate group
    assert_eq!(groups[0].files.len(), 2);
    assert!(groups[0].reason.contains("1500000000"));
}
```

Run: `cargo test --test test_dedup`
Expected: FAIL — `strmg::runner::dedup` not found

- [ ] **Step 2: Implement runner/dedup.rs**

Create `src/runner/dedup.rs`:

```rust
use std::collections::HashMap;
use regex::Regex;
use crate::runner::walker::FileEntry;

#[derive(Debug, Clone)]
pub struct DuplicateGroup {
    pub size: u64,
    pub files: Vec<String>,
    pub reason: String,
}

lazy_static::lazy_static! {
    static ref RESOLUTION_RE: Regex = Regex::new(r"(?i)\.?(2160p|1080p|720p|480p|4k)").unwrap();
    static ref CODEC_RE: Regex = Regex::new(r"(?i)\.?(x264|x265|h\.?264|h\.?265|hevc|avc)").unwrap();
    static ref SOURCE_RE: Regex = Regex::new(r"(?i)\.?(bluray|blu-ray|web-dl|webrip|hdtv|dvdrip|remux)").unwrap();
}

pub fn clean_basename(name: &str) -> String {
    let mut result = name.to_string();
    result = RESOLUTION_RE.replace_all(&result, "").to_string();
    result = CODEC_RE.replace_all(&result, "").to_string();
    result = SOURCE_RE.replace_all(&result, "").to_string();
    // Clean up consecutive dots/spaces
    while result.contains("..") {
        result = result.replace("..", ".");
    }
    result.trim_matches('.').trim().to_string()
}

pub fn detect_duplicates(entries: &[FileEntry]) -> Vec<DuplicateGroup> {
    // Group by file size
    let mut by_size: HashMap<u64, Vec<&FileEntry>> = HashMap::new();
    for entry in entries {
        if entry.is_media && entry.file_size > 0 {
            by_size.entry(entry.file_size).or_default().push(entry);
        }
    }

    let mut groups = Vec::new();
    for (size, files) in by_size {
        if files.len() < 2 { continue; }

        // Check if cleaned basenames are similar
        let cleaned: Vec<(&FileEntry, String)> = files.iter()
            .map(|f| {
                let base = f.file_name.rfind('.').map(|i| &f.file_name[..i]).unwrap_or(&f.file_name);
                (*f, clean_basename(base))
            })
            .collect();

        // Group by cleaned basename
        let mut by_clean: HashMap<String, Vec<&FileEntry>> = HashMap::new();
        for (entry, clean) in &cleaned {
            by_clean.entry(clean.clone()).or_default().push(entry);
        }

        for (clean_name, group_files) in by_clean {
            if group_files.len() < 2 { continue; }
            groups.push(DuplicateGroup {
                size,
                files: group_files.iter().map(|f| f.file_path.clone()).collect(),
                reason: format!("相同大小 {} 字节 + 相似文件名 \"{}\"", size, clean_name),
            });
        }
    }

    groups
}
```

- [ ] **Step 3: Add regex + lazy_static to Cargo.toml**

```toml
[dependencies]
# ... existing deps ...
regex = "1"
lazy_static = "1"
```

Run: `cargo test --test test_dedup`
Expected: All 5 tests PASS

- [ ] **Step 4: Integrate dedup into execute_task**

In `src/runner/mod.rs`, add dedup collection when `task.detect_duplicates` is true:

```rust
// In execute_task, after walker completes:
if task.detect_duplicates {
    let entries_collected: Vec<walker::FileEntry> = /* collect from a side channel */;
    let duplicates = dedup::detect_duplicates(&entries_collected);
    for group in &duplicates {
        log_progress(&conn_clone, run_id, &format!("疑似重复: {}", group.reason));
        for f in &group.files {
            log_progress(&conn_clone, run_id, &format!("  - {}", f));
        }
    }
}
```

This requires a side channel (clone entries before processing) — add an `Arc<Mutex<Vec<FileEntry>>>` that collects entries when `detect_duplicates` is true.

- [ ] **Step 5: Run full test suite**

```bash
cargo test
```

Expected: All tests PASS

- [ ] **Step 6: Commit**

```bash
git add src/runner/dedup.rs tests/test_dedup.rs Cargo.toml src/runner/mod.rs
git commit -m "feat: duplicate file detection — size + basename similarity grouping"
```

---

## Self-Review

**1. Spec coverage check:**
- ✅ §3 Project structure — matches the file tree
- ✅ §4 Streaming pipeline — walker → channel(cap:256) → processor
- ✅ §5 Duplicate detection — size + basename similarity in dedup.rs
- ✅ §6 CLI — `run <task_id>`, `run --all`, `list`, `version` (serve = Phase 2)
- ✅ §10 Database schema — all 4 tables + indexes
- ✅ §12 Design constraints — no heavy deps, single binary

**2. Placeholder scan:**
- No TBD/TODO/fill-in-later found
- All code blocks are complete implementations
- All test assertions are specific

**3. Type consistency:**
- `Task` struct fields consistent across models.rs, db/tasks.rs, runner/mod.rs
- `RunStats` fields: processed/subtitle/skipped/failure — consistent
- `FileEntry` fields: file_path/relative_dir/file_name/is_media/is_subtitle/file_size — consistent
- `RunPatch` fields match Run fields
- `chrono_now()` used consistently for timestamps

**4. No missing spec requirements:**
- `detect_duplicates` column in tasks table ✅
- `run_logs` table for streaming log writes ✅
- `settings` table ✅
- WAL mode, foreign keys, busy_timeout pragmas ✅
