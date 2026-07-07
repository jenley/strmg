use std::sync::{Arc, Mutex};
use rusqlite::Connection;

fn setup_db() -> Connection {
    let conn = Connection::open_in_memory().unwrap();
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();
    strmg::db::run_migrations(&conn).unwrap();
    conn
}

#[test]
fn test_default_password_admin() {
    let conn = setup_db();
    // Simulate first run: set default password
    let hash = strmg::auth::hash_password("admin");
    conn.execute(
        "INSERT INTO settings (key, value) VALUES ('admin_password_hash', ?1)",
        [&hash],
    ).unwrap();

    // Verify login works
    let stored: String = conn.query_row(
        "SELECT value FROM settings WHERE key = 'admin_password_hash'",
        [],
        |row| row.get(0),
    ).unwrap();
    assert!(strmg::auth::verify_password("admin", &stored));
    assert!(!strmg::auth::verify_password("wrong", &stored));
}

#[test]
fn test_login_returns_token() {
    let conn = setup_db();
    let hash = strmg::auth::hash_password("admin");
    conn.execute(
        "INSERT INTO settings (key, value) VALUES ('admin_password_hash', ?1)",
        [&hash],
    ).unwrap();

    // Generate token
    let token = strmg::auth::generate_token();
    let token_hash = strmg::auth::hash_token(&token);
    conn.execute(
        "INSERT OR REPLACE INTO settings (key, value) VALUES ('session_token_hash', ?1)",
        [&token_hash],
    ).unwrap();

    // Verify token
    let stored_hash: String = conn.query_row(
        "SELECT value FROM settings WHERE key = 'session_token_hash'",
        [],
        |row| row.get(0),
    ).unwrap();
    assert!(strmg::auth::verify_token(&token, &stored_hash));
}

#[test]
fn test_password_change() {
    let conn = setup_db();
    // Set initial password
    let hash = strmg::auth::hash_password("admin");
    conn.execute(
        "INSERT INTO settings (key, value) VALUES ('admin_password_hash', ?1)",
        [&hash],
    ).unwrap();

    // Change password
    let new_hash = strmg::auth::hash_password("newpass");
    conn.execute(
        "UPDATE settings SET value = ?1 WHERE key = 'admin_password_hash'",
        [&new_hash],
    ).unwrap();

    // Verify old password fails, new works
    let stored: String = conn.query_row(
        "SELECT value FROM settings WHERE key = 'admin_password_hash'",
        [],
        |row| row.get(0),
    ).unwrap();
    assert!(!strmg::auth::verify_password("admin", &stored));
    assert!(strmg::auth::verify_password("newpass", &stored));
}
