use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};

static COUNTER: AtomicU32 = AtomicU32::new(0);

fn temp_config_path() -> PathBuf {
    let n = COUNTER.fetch_add(1, Ordering::SeqCst);
    let mut path = std::env::temp_dir();
    path.push(format!("strmg_test_{}_{}.toml", std::process::id(), n));
    path
}

#[test]
fn test_load_config_defaults() {
    let path = temp_config_path();
    fs::write(&path, "").unwrap();
    let cfg = strmg::config::load_config(Some(path.to_str().unwrap())).unwrap();
    assert_eq!(cfg.server.port, 4200);
    assert_eq!(cfg.server.host, "0.0.0.0");
    assert_eq!(cfg.database.path, "data/strmg.db");
    assert_eq!(cfg.logging.retention_days, 30);
    fs::remove_file(&path).ok();
}

#[test]
fn test_load_config_partial_override() {
    let path = temp_config_path();
    fs::write(&path, r#"
[server]
port = 8080
"#).unwrap();
    let cfg = strmg::config::load_config(Some(path.to_str().unwrap())).unwrap();
    assert_eq!(cfg.server.port, 8080);
    assert_eq!(cfg.server.host, "0.0.0.0");
    fs::remove_file(&path).ok();
}

#[test]
fn test_load_config_full() {
    let path = temp_config_path();
    fs::write(&path, r#"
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
    let cfg = strmg::config::load_config(Some(path.to_str().unwrap())).unwrap();
    assert_eq!(cfg.server.port, 9090);
    assert_eq!(cfg.server.host, "127.0.0.1");
    assert_eq!(cfg.auth.admin_password, "secret");
    assert_eq!(cfg.database.path, "/custom/path.db");
    assert_eq!(cfg.logging.dir, "/custom/logs");
    assert_eq!(cfg.logging.retention_days, 7);
    assert_eq!(cfg.logging.max_files, 3);
    fs::remove_file(&path).ok();
}

#[test]
fn test_load_config_missing_file() {
    let result = strmg::config::load_config(Some("/nonexistent/path.toml"));
    assert!(result.is_err());
}
