use std::fs::OpenOptions;
use std::io::Write;
use std::sync::Mutex;

static LOG_DIR: Mutex<Option<String>> = Mutex::new(None);

/// Initialize the log directory. Call once at startup.
pub fn init(dir: &str) {
    let mut guard = LOG_DIR.lock().unwrap();
    *guard = Some(dir.to_string());
    let _ = std::fs::create_dir_all(dir);
}

/// Log a message to both stderr and a daily log file.
pub fn msg(text: &str) {
    let now = chrono::Local::now();
    let ts = now.format("%Y-%m-%d %H:%M:%S").to_string();
    let line = format!("[{}] {}\n", ts, text);

    // Always write to stderr (Docker log driver)
    let _ = std::io::stderr().write_all(line.as_bytes());

    // Also write to daily log file
    let guard = LOG_DIR.lock().unwrap();
    if let Some(ref dir) = *guard {
        let date = now.format("%Y-%m-%d").to_string();
        let path = format!("{}/strmg-{}.log", dir, date);
        if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(&path) {
            let _ = f.write_all(line.as_bytes());
        }
    }
}

/// Macro that logs formatted output to both stderr and daily log file.
/// Usage: log_msg!("text {}", arg);
#[macro_export]
macro_rules! log_msg {
    ($($arg:tt)*) => {{
        let msg = format!($($arg)*);
        $crate::log::msg(&msg);
    }};
}
