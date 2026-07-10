# strmg

轻量级 STRM 文件生成器，专为自托管媒体服务器（Jellyfin/Emby）设计。

## 功能特点

- 🎬 从媒体库生成 STRM 文件
- 🔒 基于 Web 的管理界面
- 📱 移动端友好设计
- 🐳 Docker 一键部署
- ⚡ Rust + Axum 高性能后端
- 💾 SQLite 数据库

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

## 常用命令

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