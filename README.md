# strmg

轻量级 STRM 文件生成器，专为自托管媒体服务器（Jellyfin/Emby）设计。

## 项目特点

- 🎯 **专注核心功能** - 只做 STRM 文件生成，简单高效
- ⚡ **Rust + Axum** - 高性能异步后端，资源占用低
- 📱 **移动端优先** - 专为手机浏览器优化的管理界面
- 🐳 **Docker 一键部署** - 开箱即用，无需复杂配置
- 💾 **SQLite 轻量存储** - 无需额外数据库服务
- 🔒 **安全认证** - 内置密码认证和会话管理

## 功能特点

### 核心功能
- **STRM 文件生成** - 从媒体目录自动生成 STRM 文件
- **任务管理** - 支持 CRON 定时任务和手动触发
- **文件监控** - 实时监控目录变化，自动触发任务
- **运行记录** - 完整的任务执行历史和统计

### 管理功能
- **Web 管理界面** - 响应式设计，支持手机/平板/桌面
- **目录浏览器** - 可视化选择媒体目录
- **配置管理** - 在线修改配置，无需重启
- **备份恢复** - 数据库备份和恢复功能

### 集成功能
- **CloudDrive2 Webhook** - 支持 CloudDrive2 实时同步通知
- **WebSocket 实时推送** - 任务状态实时更新
- **容器日志查看** - 在线查看 Docker 容器日志
- **文件预览** - 预览媒体文件信息

## 快速开始

### Docker 部署（推荐）

1. **克隆仓库**
```bash
git clone <仓库地址> strmg
cd strmg
```

2. **创建配置文件**
```bash
cp config.toml.example config.toml
```

3. **编辑配置**
```toml
[server]
port = 4200
host = "0.0.0.0"

[auth]
admin_password = "设置你的密码"

[database]
path = "data/strmg.db"

[logging]
dir = "data/logs"
retention_days = 30
max_files = 7
```

4. **启动服务**
```bash
docker-compose up -d
```

5. **访问界面**
打开浏览器访问 `http://你的IP:4200`

### 手动编译

```bash
# 安装 Rust
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh

# 编译
cargo build --release

# 运行
./target/release/strmg serve
```

## Docker Compose 配置

完整的 `docker-compose.yml` 配置说明：

```yaml
services:
  strmg:
    build: .                          # 从本地 Dockerfile 构建
    image: strmg:latest               # 镜像名称
    container_name: strmg             # 容器名称
    restart: unless-stopped           # 重启策略：除非手动停止，否则自动重启
    ports:
      - "4200:4200"                   # 端口映射：宿主机端口:容器端口
    volumes:
      - ./data:/app/data              # 数据目录（必须）
      - /path/to/media:/media         # 媒体目录（按需修改）
      - /path/to/cloudnas:/cloudnas:rslave  # 云存储挂载（按需）
    environment:
      - TZ=Asia/Shanghai              # 时区设置
    deploy:
      resources:
        limits:
          memory: 256M                # 内存限制
          cpus: '1.0'                 # CPU 限制
    logging:
      driver: json-file
      options:
        max-size: "10m"               # 单个日志文件最大 10MB
        max-file: "3"                 # 最多保留 3 个日志文件
```

### 配置项说明

| 配置项 | 说明 | 修改建议 |
|--------|------|----------|
| `build` | 从本地构建镜像 | 使用远程镜像时删除此行 |
| `image` | 镜像名称 | 可改为你的镜像仓库地址 |
| `container_name` | 容器名称 | 按需修改 |
| `restart` | 重启策略 | `always` / `on-failure` / `unless-stopped` |
| `ports` | 端口映射 | 修改左侧端口号改变访问端口 |
| `volumes` | 目录挂载 | **必须修改为你的实际路径** |
| `environment` | 环境变量 | 时区、语言等 |
| `deploy.resources` | 资源限制 | 根据服务器配置调整 |
| `logging` | 日志配置 | 日志文件大小和数量 |

## 目录挂载说明

Docker 部署需要挂载以下目录：

```yaml
volumes:
  # 数据目录（数据库、日志）
  - ./data:/app/data

  # 媒体文件目录（根据你的实际情况修改）
  - /path/to/your/media:/media

  # 云存储挂载目录（如果使用 CloudNAS 等）
  - /path/to/cloudnas:/cloudnas:rslave
```

### 挂载示例

**场景一：本地媒体库**
```yaml
volumes:
  - ./data:/app/data
  - /mnt/media:/media
```

**场景二：NAS + 云存储**
```yaml
volumes:
  - ./data:/app/data
  - /vol1/1000/MP-data:/MP-data
  - /vol1/1000/CloudNAS:/CloudNAS:rslave
```

**场景三：多目录挂载**
```yaml
volumes:
  - ./data:/app/data
  - /mnt/movies:/media/movies
  - /mnt/tv:/media/tv
  - /mnt/anime:/media/anime
```

## 配置说明

| 配置项 | 说明 | 默认值 |
|--------|------|--------|
| `server.port` | 服务端口 | 4200 |
| `server.host` | 监听地址 | 0.0.0.0 |
| `auth.admin_password` | 管理密码 | 空 |
| `database.path` | 数据库路径 | data/strmg.db |
| `logging.dir` | 日志目录 | data/logs |
| `logging.retention_days` | 日志保留天数 | 30 |
| `logging.max_files` | 最大日志文件数 | 7 |

## CLI 命令

```bash
# 启动 Web 服务
strmg serve

# 执行指定任务
strmg run <task_id>

# 执行所有启用的任务
strmg run --all

# 试运行（不实际执行）
strmg run --all --dry

# 列出所有任务
strmg list

# 显示版本
strmg version
```

## 常用 Docker 命令

```bash
# 启动服务
docker-compose up -d

# 停止服务
docker-compose down

# 查看日志
docker-compose logs -f

# 重启服务
docker-compose restart

# 更新版本
docker-compose pull
docker-compose up -d
```

## 系统要求

- Docker 20.10+
- Docker Compose 2.0+
- 建议内存：256MB+
- 建议 CPU：1 核+

## 许可证

MIT