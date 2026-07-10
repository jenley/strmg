# strmg

A lightweight STRM file generator for self-hosted media servers (Jellyfin/Emby).

## Features

- 🎬 Generate STRM files from your media library
- 🔒 Web-based management interface
- 📱 Mobile-friendly design
- 🐳 Docker support
- ⚡ Fast Rust backend with Axum
- 💾 SQLite database

## Quick Start

### Docker (Recommended)

```bash
docker-compose up -d
```

Access the web interface at `http://localhost:4200`

### Manual

```bash
# Build
cargo build --release

# Run
./target/release/strmg
```

## Configuration

Copy `config.toml.example` to `config.toml` and edit:

```toml
[server]
port = 4200
host = "0.0.0.0"

[auth]
admin_password = "your-password"

[database]
path = "data/strmg.db"

[logging]
dir = "data/logs"
retention_days = 30
max_files = 7
```

## License

MIT