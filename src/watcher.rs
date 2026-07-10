use crate::log_msg;
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Instant;
use rusqlite::Connection;
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use notify::event::{ModifyKind, RenameMode};
use tokio::sync::mpsc;

use crate::db;
use crate::models::Task;
use crate::runner;

/// Check if a path is on a network/filesystem that doesn't support inotify.
fn is_unwatchable_fs(path: &str) -> bool {
    use std::ffi::CString;
    use std::mem::MaybeUninit;
    let Ok(c_path) = CString::new(path) else { return false };
    let mut buf: MaybeUninit<libc::statfs> = MaybeUninit::uninit();
    if unsafe { libc::statfs(c_path.as_ptr(), buf.as_mut_ptr()) } != 0 {
        return false;
    }
    let fs = unsafe { buf.assume_init() };
    let ftype = fs.f_type as u64;
    matches!(ftype,
        0x6969 | 0x517B | 0xFF534D42 | 0x65735543 | 0x65735546
        | 0x73757245 | 0x01021994 | 0x28cd3d45 | 0x72B6 | 0x9123683E
    )
}

pub struct WatchManager {
    watcher: Mutex<RecommendedWatcher>,
    registered: Mutex<HashSet<String>>,
    conn: Arc<Mutex<Connection>>,
}

impl WatchManager {
    pub fn new(conn: Arc<Mutex<Connection>>) -> Arc<Self> {
        let (tx, mut rx) = mpsc::channel::<notify::Result<Event>>(256);
        let mut watcher = RecommendedWatcher::new(
            move |res: notify::Result<Event>| { let _ = tx.blocking_send(res); },
            notify::Config::default(),
        ).expect("无法创建文件系统监听器");

        let mut registered = HashSet::new();
        let watchable = {
            let c = conn.lock().unwrap();
            db::tasks::list(&c).unwrap_or_default()
                .into_iter().filter(|t| t.enabled && t.watch_enabled).collect::<Vec<_>>()
        };

        for task in &watchable {
            if is_unwatchable_fs(&task.source_path) {
                log_msg!("跳过inotify: {} (网络文件系统，请使用CloudDrive2 webhook)", task.source_path);
                continue;
            }
            if let Err(e) = watcher.watch(Path::new(&task.source_path), RecursiveMode::Recursive) {
                log_msg!("无法监控目录 {}: {}", task.source_path, e);
            } else {
                registered.insert(normalize_path(&task.source_path));
            }
        }

        let manager = Arc::new(Self { watcher: Mutex::new(watcher), registered: Mutex::new(registered), conn: conn.clone() });
        let conn_clone = conn.clone();
        tokio::spawn(async move {
            let mut recent: HashMap<std::path::PathBuf, Instant> = HashMap::new();
            let debounce = std::time::Duration::from_secs(2);
            while let Some(res) = rx.recv().await {
                let event = match res { Ok(e) => e, Err(_) => continue };
                let now = Instant::now();
                let fresh: Vec<_> = event.paths.iter().filter(|p| {
                    match recent.get(*p) { Some(last) if now.duration_since(*last) < debounce => false, _ => { recent.insert((*p).clone(), now); true } }
                }).cloned().collect();
                if fresh.is_empty() { continue; }
                if recent.len() > 1000 { recent.retain(|_, v| now.duration_since(*v) < debounce); }
                match event.kind {
                    EventKind::Create(_) => handle_create(&conn_clone, &fresh),
                    EventKind::Remove(_) => handle_remove(&conn_clone, &fresh),
                    EventKind::Modify(ModifyKind::Name(mode)) => match mode {
                        RenameMode::From => handle_remove(&conn_clone, &fresh),
                        RenameMode::To => handle_create(&conn_clone, &fresh),
                        RenameMode::Both => {
                            if let Some(pair) = event.paths.get(0).zip(event.paths.get(1)) {
                                handle_remove(&conn_clone, &[pair.0.clone()]);
                                handle_create(&conn_clone, &[pair.1.clone()]);
                            }
                        }
                        _ => {}
                    },
                    _ => {}
                }
            }
        });

        let n = manager.registered.lock().unwrap().len();
        if n > 0 { log_msg!("已启动文件监控: {} 个任务", n); }
        manager
    }

    pub fn add_watch(&self, source_path: &str) {
        let normalized = normalize_path(source_path);
        let mut registered = self.registered.lock().unwrap();
        if registered.contains(&normalized) { return; }
        if is_unwatchable_fs(&normalized) { log_msg!("跳过inotify: {} (网络文件系统，请使用CloudDrive2 webhook)", normalized); return; }
        let mut watcher = self.watcher.lock().unwrap();
        match watcher.watch(Path::new(&normalized), RecursiveMode::Recursive) {
            Ok(_) => { registered.insert(normalized.clone()); log_msg!("文件监控: 已注册目录 {}", normalized); }
            Err(e) => { log_msg!("文件监控: 注册目录失败 {}: {}", normalized, e); }
        }
    }

    pub fn remove_watch(&self, source_path: &str) {
        let normalized = normalize_path(source_path);
        { let r = self.registered.lock().unwrap(); if !r.contains(&normalized) { return; } }
        let still_needed = { let c = self.conn.lock().unwrap(); db::tasks::list(&c).unwrap_or_default().into_iter().any(|t| t.enabled && t.watch_enabled && normalize_path(&t.source_path) == normalized) };
        if still_needed { return; }
        let mut registered = self.registered.lock().unwrap();
        if !registered.contains(&normalized) { return; }
        let mut watcher = self.watcher.lock().unwrap();
        match watcher.unwatch(Path::new(&normalized)) {
            Ok(_) => { registered.remove(&normalized); log_msg!("文件监控: 已注销目录 {}", normalized); }
            Err(e) => { log_msg!("文件监控: 注销目录失败 {}: {}", normalized, e); }
        }
    }
}

fn normalize_path(p: &str) -> String {
    if p.len() > 1 && p.ends_with('/') { p.trim_end_matches('/').to_string() } else { p.to_string() }
}

fn find_best_task<'a>(tasks: &'a [Task], path: &Path) -> Option<&'a Task> {
    tasks.iter().filter(|t| t.enabled && t.watch_enabled && path.starts_with(&t.source_path)).max_by_key(|t| t.source_path.len())
}

fn handle_create(conn: &Arc<Mutex<Connection>>, paths: &[std::path::PathBuf]) {
    for path in paths { handle_single_create(conn, path); }
}

pub fn handle_single_create(conn: &Arc<Mutex<Connection>>, path: &std::path::Path) {
    let file_name = match path.file_name().map(|n| n.to_string_lossy().to_string()) { Some(n) => n, None => return };
    if file_name.starts_with('.') { return; }
    let task = { let c = conn.lock().unwrap(); let tasks = db::tasks::list(&c).unwrap_or_default(); match find_best_task(&tasks, path) { Some(t) => t.clone(), None => return } };
    let extensions = runner::build_extension_set(&task.download_extensions);
    let subtitles = runner::build_extension_set("srt,ass,ssa,sub,idx");
    let is_media = runner::has_extension(&file_name, &extensions);
    let is_subtitle = task.download_subtitles && runner::has_extension(&file_name, &subtitles);
    if !is_media && !is_subtitle { return; }
    let relative = path.strip_prefix(&task.source_path).ok();
    let relative_dir = match relative { Some(r) => match r.parent() { Some(p) if !p.as_os_str().is_empty() => p.to_string_lossy().to_string(), _ => String::new() }, None => String::new() };
    let target_dir = if relative_dir.is_empty() { task.target_path.clone() } else { format!("{}/{}", task.target_path, relative_dir) };
    if let Err(e) = std::fs::create_dir_all(&target_dir) { log_msg!("文件监控: 目录创建失败 {}: {}", target_dir, e); return; }
    if is_subtitle {
        let target_file = format!("{}/{}", target_dir, file_name);
        if !task.overwrite_existing && Path::new(&target_file).exists() { return; }
        match std::fs::copy(path, &target_file) { Ok(_) => log_msg!("文件监控: 字幕复制 {}", file_name), Err(e) => log_msg!("文件监控: 字幕复制失败 {}: {}", file_name, e) }
        return;
    }
    let strm_name = file_name.rfind('.').map(|i| format!("{}.strm", &file_name[..i])).unwrap_or_else(|| format!("{}.strm", file_name));
    let strm_path = format!("{}/{}", target_dir, strm_name);
    if !task.overwrite_existing {
        if let (Ok(sm), Ok(src)) = (std::fs::metadata(&strm_path), std::fs::metadata(path)) {
            if sm.modified().ok() >= src.modified().ok() { return; }
        }
    }
    let content = runner::strm::build_strm_content(&task.strm_format, &task.custom_url_prefix, &task.source_path, &relative_dir, &file_name);
    match std::fs::write(&strm_path, &content) { Ok(_) => log_msg!("文件监控: 创建 {}", strm_name), Err(e) => log_msg!("文件监控: 创建失败 {}: {}", strm_name, e) }
}

fn handle_remove(conn: &Arc<Mutex<Connection>>, paths: &[std::path::PathBuf]) {
    for path in paths { handle_single_remove(conn, path); }
}

pub fn handle_single_remove(conn: &Arc<Mutex<Connection>>, path: &std::path::Path) {
    let file_name = match path.file_name().map(|n| n.to_string_lossy().to_string()) { Some(n) => n, None => return };
    if file_name.starts_with('.') { return; }
    let task = { let c = conn.lock().unwrap(); let tasks = db::tasks::list(&c).unwrap_or_default(); match tasks.iter().filter(|t| t.enabled && t.watch_enabled && t.delete_orphaned && path.starts_with(&t.source_path)).max_by_key(|t| t.source_path.len()) { Some(t) => t.clone(), None => return } };
    let extensions = runner::build_extension_set(&task.download_extensions);
    if !runner::has_extension(&file_name, &extensions) { return; }
    let relative = match path.strip_prefix(&task.source_path) { Ok(r) => r, Err(_) => return };
    let relative_dir = match relative.parent() { Some(p) if !p.as_os_str().is_empty() => p.to_string_lossy().to_string(), _ => String::new() };
    let target_dir = if relative_dir.is_empty() { task.target_path.clone() } else { format!("{}/{}", task.target_path, relative_dir) };
    let strm_name = file_name.rfind('.').map(|i| format!("{}.strm", &file_name[..i])).unwrap_or_else(|| format!("{}.strm", file_name));
    let strm_path = format!("{}/{}", target_dir, strm_name);
    if Path::new(&strm_path).exists() { match std::fs::remove_file(&strm_path) { Ok(_) => log_msg!("文件监控: 删除孤立文件 {}", strm_name), Err(e) => log_msg!("文件监控: 删除失败 {}: {}", strm_name, e) } }
    let subtitles = runner::build_extension_set("srt,ass,ssa,sub,idx");
    let stem = file_name.rfind('.').map(|i| &file_name[..i]).unwrap_or(&file_name);
    for ext in &subtitles { let sub_path = format!("{}/{}.{}", target_dir, stem, ext); if Path::new(&sub_path).exists() { let _ = std::fs::remove_file(&sub_path); } }
}
