# strmg Rust 重写设计文档

> 日期: 2026-07-07
> 状态: 草案
> 范围: V1 核心重写 + V2 功能路线图

---

## 1. 背景与动机

### 当前问题

strmg 是一个 Node.js 单页应用，用于自动化生成 `.strm` 文件供 Jellyfin/Emby 使用。当前版本存在以下问题：

1. **内存占用过高** — 处理 10 万文件时峰值约 140MB，原因：
   - `details[]` 数组全量累积日志消息（~80MB）
   - `filesToProcess[]` 全量收集文件列表（~50MB）
   - `sourceFileNames` Set 全量持有 basename（~10MB）
   - `mkdirCache` 与 `dirsNeeded` 重复存储
2. **依赖 Node.js 运行时** — 镜像体积大，冷启动慢
3. **无媒体服务器集成** — 生成 strm 后依赖媒体服务器自行扫描，延迟高

### 目标

- 将核心引擎用 Rust 重写，从根本上解决内存问题
- 保持 CLI + Web UI 的完整功能
- Docker Compose 部署，单容器运行
- V1 聚焦核心：任务引擎 + 文件监控
- V2 逐步加入 Emby 刷新、元数据抓取等

---

## 2. 架构决策

| 决策项 | 选择 | 理由 |
|---|---|---|
| 交互模式 | CLI + 完整 Web UI | 保留当前 strmg 的全部能力 |
| 前端 | vanilla JS 重写 | 零构建步骤，直接 COPY 到镜像 |
| Web 框架 | axum | 生态最成熟，异步性能好 |
| 数据库 | rusqlite (bundled) | API 简洁，同步包装异步，当前 better-sqlite3 也是同步 |
| 文件监控 | notify crate | 跨平台，比 fs.watch 更可靠 |
| 项目结构 | 单二进制 + 子命令 | 类 rclone，部署最简 |
| 部署 | Docker Compose | 单容器，volume 挂载配置和数据 |

---

## 3. 项目结构

```
strmg/
├── Cargo.toml
├── Dockerfile
├── docker-compose.yml
├── config.toml.example
├── src/
│   ├── main.rs              # 入口：解析子命令
│   ├── cli.rs               # clap 子命令定义
│   ├── config.rs            # TOML 配置加载
│   ├── db/
│   │   ├── mod.rs           # 连接管理（WAL 模式）
│   │   ├── schema.rs        # 建表 + 迁移
│   │   ├── tasks.rs         # 任务 CRUD
│   │   └── runs.rs          # 运行记录 + 日志
│   ├── runner/
│   │   ├── mod.rs           # 任务执行主逻辑
│   │   ├── walker.rs        # 流式文件遍历器
│   │   ├── strm.rs          # STRM 内容生成
│   │   └── dedup.rs         # 重复文件检测
│   ├── watcher.rs           # 实时文件监控
│   ├── scheduler.rs         # cron 调度
│   ├── api/
│   │   ├── mod.rs           # axum router 组装
│   │   ├── tasks.rs         # /api/tasks
│   │   ├── runs.rs          # /api/runs
│   │   ├── files.rs         # /api/files
│   │   ├── preview.rs       # /api/preview
│   │   ├── config.rs        # /api/config
│   │   ├── auth.rs          # 认证中间件
│   │   └── ws.rs            # WebSocket
│   └── ws.rs                # WebSocket hub
├── web/                     # 前端源码
│   ├── index.html
│   ├── app.js
│   ├── ws.js
│   └── style.css
└── data/                    # 运行时数据（volume 挂载）
    ├── strmg.db
    └── logs/
```

### 关键依赖

```toml
[dependencies]
axum = "0.8"
tokio = { version = "1", features = ["full"] }
rusqlite = { version = "0.32", features = ["bundled"] }
tokio-cron-scheduler = "0.12"
notify = "7"
clap = { version = "4", features = ["derive"] }
serde = { version = "1", features = ["derive"] }
toml = "0.8"
tokio-tungstenite = "0.26"
tower-http = { version = "0.6", features = ["cors", "fs"] }
sha2 = "0.10"
rand = "0.8"
globset = "0.4"
rayon = "1.10"
```

---

## 4. 流式任务执行（核心内存优化）

### 架构对比

```
Node.js 当前:
  collectFiles() → filesToProcess[10万] → processBatch()
  内存峰值: ~140MB（全量驻留）

Rust 流水线:
  Walker ──channel(cap:256)──► Processor
  内存峰值: ~10MB（仅 channel 缓冲区）
```

### 三阶段流水线

**阶段1: Walker（生产者）**
- 递归遍历源目录，每发现一个文件就 `send` 到 channel
- 不持有任何集合，遍历完即释放目录句柄
- 用 rayon 并行扫描子目录
- channel 满时自动背压（bounded channel）

**阶段2: Processor（消费者）**
- 从 channel `recv` 文件条目
- 每处理一个文件：生成 strm → 写入 → 立即释放
- 日志直接写 DB，不累积在内存
- 统计计数器用 `AtomicU64`，零分配

**阶段3: Orphan Cleanup（可选）**
- 用 `HashSet<String>` 收集 basename（仅在 `delete_orphaned=true` 时）
- 处理完成后遍历目标目录做清理
- 清理完立即释放

**阶段4: Duplicate Detection（可选）**
- 在 walker 阶段收集 `(file_size, basename)` 到临时 HashMap（仅在 `detect_duplicates=true` 时）
- 处理完成后按文件大小分组，同大小文件比较清洗后的基名
- 输出疑似重复组到运行记录
- 分析完成后立即释放

### 内存对比

| 数据 | Node.js | Rust |
|---|---|---|
| 文件列表 | `filesToProcess[]` ~50MB | channel 缓冲 256 条 ~50KB |
| 日志 | `details[]` ~80MB | 直接写 DB，不驻留 |
| 目录缓存 | `mkdirCache` + `dirsNeeded` | 单个 `DashSet` |
| basename 集合 | `sourceFileNames` ~10MB | `HashSet` ~10MB（仅 orphan） |
| **峰值** | **~140MB** | **~15MB** |

### 进度广播

- WebSocket 通过 `tokio::sync::broadcast` 分发
- 每个 run 一个 broadcast channel
- 订阅者用 `broadcast::Receiver` 接收，无需维护客户端集合
- DB 写入节流：每 2 秒一次（与当前一致）

---

## 5. 重复文件检测

在 walker 阶段检测重复文件，输出到报告中（不自动删除）。

### 检测策略

1. **文件大小 + 基名相似度** — 先按文件大小分组，同大小文件再比较基名
2. **基名清洗** — 去除分辨率标记（1080p/2160p）、编码标记（x264/x265/HEVC）、来源标记（BluRay/WEB-DL）等
3. **输出格式** — 运行记录中标记疑似重复，前端可查看

```rust
struct DuplicateGroup {
    size: u64,
    files: Vec<FileEntry>,  // 相同大小的文件列表
    reason: String,          // "相同文件大小 + 相似文件名"
}
```

### 实现位置

在 `runner/dedup.rs` 中实现。Walker 阶段收集 `(size, basename)` 到一个临时 HashMap，处理完成后做分组分析。仅在 `detect_duplicates=true` 时启用。

---

## 6. CLI 子命令

```
strmg serve                           # 启动 Web 服务器 + 调度器 + 文件监控（主模式）
strmg run <task_id> [--dry]           # 一次性执行指定任务（--dry 预览模式，不写文件）
strmg run --all [--dry]               # 执行所有启用的任务
strmg list                            # 列出任务（表格输出）
strmg version                         # 版本号
```

### 两种运行模式

**长驻模式（`strmg serve`）**
- 启动 Web 服务器 + cron 调度器 + 文件监控
- Docker 容器默认运行模式
- 适合：始终在线的 NAS 环境

**单次模式（`strmg run`）**
- 执行一次任务然后退出
- 配合 systemd timer / cron 使用
- 适合：资源紧张的设备，不需要长驻进程

### systemd timer 集成

```ini
# /etc/systemd/system/strmg.service
[Unit]
Description=strmg STRM Generator

[Service]
Type=oneshot
ExecStart=/usr/local/bin/strmg run --all
```

```ini
# /etc/systemd/system/strmg.timer
[Unit]
Description=strmg daily scan timer

[Timer]
OnCalendar=*-*-* 03:00:00
Persistent=true

[Install]
WantedBy=timers.target
```

Docker 环境中可用 `restart: "no"` + external cron 触发，或用 `docker compose` 的 `restart: unless-stopped` 保持长驻。

---

## 7. Web API

### 路由表（与当前 strmg 完全兼容）

```
POST   /api/auth/login
POST   /api/auth/logout
POST   /api/auth/password

GET    /api/tasks
POST   /api/tasks
GET    /api/tasks/:id
PUT    /api/tasks/:id
DELETE /api/tasks/:id
POST   /api/tasks/:id/trigger

GET    /api/runs
GET    /api/runs/:id
DELETE /api/runs/:id
DELETE /api/runs

GET    /api/config
PUT    /api/config

POST   /api/preview
GET    /api/files
GET    /api/files/content
DELETE /api/files

WS     /ws/runs?token=xxx
```

### WebSocket 消息格式

```json
// 客户端 → 服务端
{"type": "subscribeRun", "runId": "xxx"}
{"type": "subscribeFileChanges"}

// 服务端 → 客户端
{"type": "runSnapshot", "run": {...}}
{"type": "runPatch", "runId": "xxx", "patch": {...}}
{"type": "fileChange", "taskId": "xxx", "change": {...}}
```

### 认证

Bearer token + SHA-256 哈希存储。中间件用 axum 的 `FromRequestParts` trait 实现。

---

## 8. Docker Compose 部署

```yaml
services:
  strmg:
    build: .
    image: strmg:latest
    container_name: strmg
    restart: unless-stopped
    ports:
      - "4200:4200"
    volumes:
      - ./config.toml:/app/config.toml
      - ./data:/app/data
      - /mnt/media:/mnt/media:ro
      - /mnt/library:/mnt/library
    environment:
      - TZ=Asia/Shanghai
```

### Dockerfile

```dockerfile
FROM rust:1.82-bookworm AS builder
WORKDIR /app
COPY . .
RUN cargo build --release

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=builder /app/target/release/strmg /usr/local/bin/
COPY web/ /app/web/
WORKDIR /app
EXPOSE 4200
CMD ["strmg", "serve"]
```

镜像体积预估：~50-80MB

### 配置文件

```toml
[server]
port = 4200
host = "0.0.0.0"

[auth]
admin_password = ""

[database]
path = "/app/data/strmg.db"

[logging]
dir = "/app/data/logs"
retention_days = 30
max_files = 7
```

任务配置存在 SQLite 中，TOML 只管服务器级配置。

---

## 9. 前端重写

### 技术选择

继续 vanilla JS，不引入框架。零构建步骤，`web/` 目录直接 COPY 到镜像。

### 改进方向

| 当前问题 | 改进方案 |
|---|---|
| 全局 DOM 查询散落各处 | `data-*` 属性 + 事件委托 |
| WebSocket 和 UI 逻辑混在一起 | 分离：`ws.js` + `ui.js` |
| CSS 变量不够彻底 | 完整设计 token 体系 |
| 移动端体验是"够用"级别 | 真正的 mobile-first，触摸优化 |
| 无加载状态骨架屏 | 关键页面加 skeleton |

### 页面结构

```
/login          → 登录页
/tasks          → 任务列表（主页）
/tasks/new      → 新建任务
/tasks/:id      → 任务详情 + 运行记录
/tasks/:id/edit → 编辑任务
/runs           → 全局运行记录
/config         → 设置页
/files          → 文件浏览器
```

### 设计语言

遵循 CLAUDE.md：Braun ET66、Dieter Rams、瑞士铁路钟。轻量、精密、温暖。

---

## 10. 数据库 Schema

```sql
CREATE TABLE tasks (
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
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    last_run_at TEXT
);

CREATE TABLE runs (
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

CREATE TABLE run_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id TEXT NOT NULL,
    line_index INTEGER NOT NULL,
    message TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY(run_id) REFERENCES runs(id) ON DELETE CASCADE
);

CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE INDEX idx_run_logs_run_id ON run_logs(run_id, line_index);
CREATE INDEX idx_runs_task_id ON runs(task_id);
CREATE INDEX idx_runs_started_at ON runs(started_at DESC);
```

注意：运行记录的 `details` 列已移除，日志完全存在 `run_logs` 表中。这是内存优化的关键——不再在内存中累积日志数组。

`max_concurrency` 控制 channel 容量和并行写入数。默认值 5 对应 channel 缓冲区大小，可按需调整（1-50）。

---

## 11. 实现分阶段

### Phase 1：核心引擎
- Cargo 项目初始化
- SQLite schema + 任务 CRUD
- 流式任务执行器（walker + channel + processor）
- `strmg run <task_id>` CLI 子命令
- 重复文件检测
- **验证点：** CLI 能创建任务、执行扫描、生成 strm

### Phase 2：Web 服务器
- axum 路由 + 静态文件服务
- 认证中间件
- 全部 REST API
- WebSocket hub
- **验证点：** 浏览器能访问 Web UI，完成任务管理

### Phase 3：调度与监控
- cron 调度器
- 文件监控（notify crate）
- 运行记录持久化
- 孤立文件清理
- **验证点：** 定时任务自动执行，文件变更实时触发

### Phase 4：前端重写
- 移动优先响应式布局
- 任务管理页面
- 运行记录 + 实时进度
- 文件浏览器 + 预览
- 设置页
- **验证点：** iPhone 上完整可用

### V2+ 路线图
- Emby/Jellyfin 增量刷新 API
- Webhook 通知
- 备份/恢复
- NFO/JPG 元数据抓取（豆瓣/TVDB）
- 电视剧匹配与重命名
- 下载器集成（aria2/qBittorrent/Transmission）

---

## 12. 设计约束

- **不引入重依赖** — 不用 Tauri/Electron，不用 React/Vue
- **不引入付费服务** — 完全自托管，不调用第三方 API（V1）
- **不破坏现有功能** — V1 能力 >= 当前 strmg
- **单二进制发布** — 前端嵌入或 COPY 到镜像，零外部依赖
- **Docker 优先** — 主要部署方式，systemd timer 作为备选
