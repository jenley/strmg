mod api;
mod auth;
mod cli;
mod config;
mod db;
mod log;
mod models;
mod runner;
mod scheduler;
mod watcher;
mod ws;

use clap::Parser;
use cli::{Cli, Command};
use std::sync::{Arc, Mutex};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let cli = Cli::parse();

    match cli.command {
        Command::Serve { config: config_path } => {
            cmd_serve(config_path).await?;
        }
        Command::Run { task_id, all, dry } => {
            cmd_run(task_id, all, dry).await?;
        }
        Command::List => {
            cmd_list()?;
        }
        Command::Version => {
            println!("strmg {}", env!("CARGO_PKG_VERSION"));
        }
    }
    Ok(())
}

fn find_config() -> Option<&'static str> {
    if std::path::Path::new("config.toml").exists() {
        Some("config.toml")
    } else if std::path::Path::new("data/config.toml").exists() {
        Some("data/config.toml")
    } else {
        None
    }
}

fn open_db() -> Result<rusqlite::Connection, Box<dyn std::error::Error>> {
    let cfg = config::load_config(find_config())?;
    let conn = db::init_db(&cfg.database.path)?;
    db::run_migrations(&conn)?;
    Ok(conn)
}

async fn cmd_serve(config_path: Option<String>) -> Result<(), Box<dyn std::error::Error>> {
    let cfg = config::load_config(config_path.as_deref().or(find_config()))?;

    // Initialize file logging
    log::init(&cfg.logging.dir);

    let conn = open_db()?;
    let conn = Arc::new(Mutex::new(conn));
    let hub = Arc::new(ws::WsHub::new());

    {
        let c = conn.lock().unwrap();
        let has_password: bool = c.query_row(
            "SELECT COUNT(*) FROM settings WHERE key = 'admin_password_hash'",
            [],
            |row| row.get::<_, i64>(0),
        ).unwrap_or(0) > 0;

        // Initialize log settings from config
        let _ = c.execute(
            "INSERT INTO settings (key, value) VALUES ('log_dir', ?1) ON CONFLICT(key) DO NOTHING",
            [&cfg.logging.dir],
        );
        let _ = c.execute(
            "INSERT INTO settings (key, value) VALUES ('log_retention_days', ?1) ON CONFLICT(key) DO NOTHING",
            [cfg.logging.retention_days.to_string()],
        );

        if !has_password && cfg.auth.admin_password.is_empty() {
            let hash = auth::hash_password("admin");
            c.execute(
                "INSERT OR REPLACE INTO settings (key, value) VALUES ('admin_password_hash', ?1)",
                [&hash],
            )?;
            log::msg("首次启动，默认密码: admin");
            log::msg("请登录后修改密码。");
        } else if !has_password {
            let hash = auth::hash_password(&cfg.auth.admin_password);
            c.execute(
                "INSERT OR REPLACE INTO settings (key, value) VALUES ('admin_password_hash', ?1)",
                [&hash],
            )?;
        }
    }

    let port = cfg.server.port;
    let host = cfg.server.host.clone();

    // Clean up old logs on startup
    {
        let c = conn.lock().unwrap();
        db::cleanup_old_logs(&c);
    }

    // Start cron scheduler in background
    let scheduler_conn = conn.clone();
    let scheduler_hub = hub.clone();
    tokio::spawn(async move {
        scheduler::run_scheduler(scheduler_conn, scheduler_hub).await;
    });

    // Start file system watchers
    let watcher = watcher::WatchManager::new(conn.clone());

    let api_router = api::router(conn.clone(), hub.clone(), watcher);
    let ws_router = axum::Router::new()
        .route("/ws/runs", axum::routing::get(api::ws::ws_handler))
        .with_state((conn.clone(), hub.clone()));

    let web_dir = if std::path::Path::new("web").exists() { "web" } else { "public" };
    let static_service = tower_http::services::ServeDir::new(web_dir);

    let app = axum::Router::new()
        .merge(api_router)
        .merge(ws_router)
        .fallback_service(static_service)
        .layer(tower_http::cors::CorsLayer::permissive());

    let addr = format!("{}:{}", host, port);
    log::msg(&format!("strmg 服务启动于 http://{}", addr));

    let listener = tokio::net::TcpListener::bind(&addr).await?;
    axum::serve(listener, app).await?;

    Ok(())
}

async fn execute_and_record(
    conn: &Arc<Mutex<rusqlite::Connection>>,
    task: &models::Task,
    run_id: &str,
    hub: Option<Arc<ws::WsHub>>,
) -> Result<(), Box<dyn std::error::Error>> {
    let run = models::Run {
        id: run_id.to_string(),
        task_id: task.id,
        task_name: task.name.clone(),
        trigger_type: "manual".into(),
        started_at: db::chrono_now(),
        completed_at: None,
        status: "running".into(),
        message: "手动触发".into(),
        processed_count: 0,
        subtitle_count: 0,
        skipped_count: 0,
        failure_count: 0,
        duplicate_count: 0,
    };
    {
        let c = conn.lock().unwrap();
        db::runs::create(&c, &run)?;
    }

    let stats = runner::execute_task(conn.clone(), task, run_id, hub).await;
    let c = conn.lock().unwrap();

    match stats {
        Ok(s) => {
            let status = if s.failure > 0 { "error" } else { "success" };
            let dup_msg = if s.duplicate > 0 { format!(", 重复 {}", s.duplicate) } else { String::new() };
            let msg = format!("完成: 生成 {}, 字幕 {}, 跳过 {}, 失败 {}{}",
                s.processed, s.subtitle, s.skipped, s.failure, dup_msg);
            db::runs::update(&c, run_id, db::runs::RunPatch {
                status: Some(status.into()),
                message: Some(msg),
                completed_at: Some(db::chrono_now()),
                processed_count: Some(s.processed as i64),
                subtitle_count: Some(s.subtitle as i64),
                skipped_count: Some(s.skipped as i64),
                failure_count: Some(s.failure as i64),
                duplicate_count: Some(s.duplicate as i64),
            })?;
            db::tasks::update_last_run(&c, task.id, &db::chrono_now())?;
        }
        Err(e) => {
            db::runs::update(&c, run_id, db::runs::RunPatch {
                status: Some("error".into()),
                message: Some(format!("执行失败: {}", e)),
                completed_at: Some(db::chrono_now()),
                ..Default::default()
            })?;
        }
    }

    // Clean up old runs and logs regardless of success/failure
    let max_history = db::get_max_run_history(&c);
    let _ = db::runs::cleanup_old_runs(&c, max_history);
    db::cleanup_old_logs(&c);
    Ok(())
}

async fn cmd_run(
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
        let conn = Arc::new(Mutex::new(conn));
        for task in enabled {
            let run_id = format!("{}-{}-cli", task.id, now);
            println!("\n▶ 任务 {}: {}", task.id, task.name);
            if dry {
                println!("  [dry] 跳过执行");
                continue;
            }
            execute_and_record(&conn, &task, &run_id, None).await?;
        }
    } else if let Some(id) = task_id {
        let task = db::tasks::get_by_id(&conn, id)?.ok_or("任务不存在")?;
        if !task.enabled {
            return Err("任务已禁用".into());
        }
        let run_id = format!("{}-{}-cli", task.id, now);
        if dry {
            println!("▶ 任务 {}: {}", task.id, task.name);
            println!("  [dry] 跳过执行");
            return Ok(());
        }
        let conn = Arc::new(Mutex::new(conn));
        execute_and_record(&conn, &task, &run_id, None).await?;
    } else {
        return Err("请指定 <task_id> 或使用 --all".into());
    }

    Ok(())
}

fn cmd_list() -> Result<(), Box<dyn std::error::Error>> {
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
