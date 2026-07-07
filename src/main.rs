mod api;
mod auth;
mod cli;
mod config;
mod db;
mod models;
mod runner;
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
    let conn = open_db()?;
    let conn = Arc::new(Mutex::new(conn));
    let hub = Arc::new(ws::WsHub::new());

    // Ensure auth is set up (create default admin if none exists)
    {
        let c = conn.lock().unwrap();
        let has_password: bool = c.query_row(
            "SELECT COUNT(*) FROM settings WHERE key = 'admin_password_hash'",
            [],
            |row| row.get::<_, i64>(0),
        ).unwrap_or(0) > 0;

        if !has_password && cfg.auth.admin_password.is_empty() {
            // First run — generate a default token
            let token = auth::generate_token();
            let hash = auth::hash_token(&token);
            let _ = c.execute(
                "INSERT OR REPLACE INTO settings (key, value) VALUES ('session_token_hash', ?1)",
                [&hash],
            );
            eprintln!("首次启动，已生成访问 token: {}", token);
            eprintln!("请保存此 token，用于 API 认证。");
        } else if !has_password {
            // Password from config
            let hash = auth::hash_password(&cfg.auth.admin_password);
            let _ = c.execute(
                "INSERT OR REPLACE INTO settings (key, value) VALUES ('admin_password_hash', ?1)",
                [&hash],
            );
        }
    }

    let port = cfg.server.port;
    let host = cfg.server.host.clone();

    // Build router
    let api_router = api::router(conn.clone());

    // WebSocket route
    let ws_state: api::ws::AppState = (conn.clone(), hub.clone());
    let ws_router = axum::Router::new()
        .route("/ws/runs", axum::routing::get(api::ws::ws_handler))
        .with_state(ws_state);

    // Static files: serve web/ if it exists, otherwise public/
    let web_dir = if std::path::Path::new("web").exists() { "web" } else { "public" };
    let static_service = tower_http::services::ServeDir::new(web_dir);

    let app = axum::Router::new()
        .merge(api_router)
        .merge(ws_router)
        .fallback_service(static_service)
        .layer(tower_http::cors::CorsLayer::permissive());

    let addr = format!("{}:{}", host, port);
    eprintln!("strmg 服务启动于 http://{}", addr);

    let listener = tokio::net::TcpListener::bind(&addr).await?;
    axum::serve(listener, app).await?;

    Ok(())
}

async fn cmd_run(
    task_id: Option<i64>,
    all: bool,
    dry: bool,
) -> Result<(), Box<dyn std::error::Error>> {
    let conn = open_db()?;
    let now = db::chrono_now();

    if dry {
        eprintln!("--dry 模式: 仅预览，不写文件");
    }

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
            {
                let c = conn.lock().unwrap();
                db::runs::create(&c, &run)?;
            }

            let stats = runner::execute_task(conn.clone(), &task, &run_id)
                .await.map_err(|e| -> Box<dyn std::error::Error> { e })?;
            let c = conn.lock().unwrap();

            let status = if stats.failure > 0 { "error" } else { "success" };
            let msg = format!("完成: 生成 {}, 字幕 {}, 跳过 {}, 失败 {}",
                stats.processed, stats.subtitle, stats.skipped, stats.failure);
            db::runs::update(&c, &run_id, db::runs::RunPatch {
                status: Some(status.into()),
                message: Some(msg.clone()),
                completed_at: Some(db::chrono_now()),
                processed_count: Some(stats.processed as i64),
                subtitle_count: Some(stats.subtitle as i64),
                skipped_count: Some(stats.skipped as i64),
                failure_count: Some(stats.failure as i64),
            })?;
            db::tasks::update_last_run(&c, task.id, &db::chrono_now())?;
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

        let conn = Arc::new(Mutex::new(conn));
        let stats = runner::execute_task(conn.clone(), &task, &run_id)
            .await.map_err(|e| -> Box<dyn std::error::Error> { e })?;
        let c = conn.lock().unwrap();

        let status = if stats.failure > 0 { "error" } else { "success" };
        let msg = format!("完成: 生成 {}, 字幕 {}, 跳过 {}, 失败 {}",
            stats.processed, stats.subtitle, stats.skipped, stats.failure);
        db::runs::update(&c, &run_id, db::runs::RunPatch {
            status: Some(status.into()),
            message: Some(msg.clone()),
            completed_at: Some(db::chrono_now()),
            processed_count: Some(stats.processed as i64),
            subtitle_count: Some(stats.subtitle as i64),
            skipped_count: Some(stats.skipped as i64),
            failure_count: Some(stats.failure as i64),
        })?;
        db::tasks::update_last_run(&c, task.id, &db::chrono_now())?;
        println!("{}", msg);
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
