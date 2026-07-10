use std::collections::HashMap;
use std::sync::RwLock;
use std::time::Instant;
use axum::{Router, Json, extract::Query, http::StatusCode};
use serde::Deserialize;
use serde_json::{json, Value};

struct CacheEntry {
    data: Value,
    inserted_at: Instant,
}

pub struct BrowseCache {
    entries: RwLock<HashMap<String, CacheEntry>>,
}

impl BrowseCache {
    pub fn new() -> Self {
        Self { entries: RwLock::new(HashMap::new()) }
    }

    fn get(&self, key: &str) -> Option<Value> {
        let map = self.entries.read().ok()?;
        let entry = map.get(key)?;
        if entry.inserted_at.elapsed().as_secs() > 30 {
            return None; // expired
        }
        Some(entry.data.clone())
    }

    fn set(&self, key: String, data: Value) {
        if let Ok(mut map) = self.entries.write() {
            // Evict old entries if cache is too large
            if map.len() > 500 {
                map.retain(|_, v| v.inserted_at.elapsed().as_secs() <= 30);
            }
            map.insert(key, CacheEntry { data, inserted_at: Instant::now() });
        }
    }
}

static CACHE: std::sync::OnceLock<BrowseCache> = std::sync::OnceLock::new();

fn get_cache() -> &'static BrowseCache {
    CACHE.get_or_init(|| BrowseCache::new())
}

pub fn routes() -> Router {
    Router::new().route("/", axum::routing::get(browse_dir))
}

#[derive(Deserialize)]
struct BrowseParams {
    path: Option<String>,
}

async fn browse_dir(Query(params): Query<BrowseParams>) -> Result<Json<Value>, StatusCode> {
    let dir = params.path.unwrap_or_else(|| "/".to_string());

    // Use blocking task with timeout for slow network mounts
    let result = tokio::task::spawn_blocking(move || browse_dir_sync(&dir))
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

    match result {
        Ok(data) => Ok(Json(data)),
        Err(status) => Err(status),
    }
}

fn browse_dir_sync(dir: &str) -> Result<Value, StatusCode> {
    // Check cache first (30s TTL)
    let cache = get_cache();
    if let Some(cached) = cache.get(dir) {
        return Ok(cached);
    }

    let canonical = std::fs::canonicalize(dir).map_err(|_| StatusCode::NOT_FOUND)?;

    let blocked = ["/etc", "/proc", "/sys", "/dev", "/root", "/boot", "/run", "/snap"];
    let dir_str = canonical.to_string_lossy();
    if blocked.iter().any(|b| dir_str == *b || dir_str.starts_with(&format!("{}/", b))) {
        return Err(StatusCode::FORBIDDEN);
    }

    let read_dir = std::fs::read_dir(&canonical).map_err(|_| StatusCode::NOT_FOUND)?;
    let dir_display = canonical.to_string_lossy().to_string();
    let parent = if dir_display == "/" {
        None
    } else {
        canonical.parent().map(|p| p.to_string_lossy().to_string())
    };

    let mut directories = Vec::new();
    for entry in read_dir.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') { continue; }
        let ft = match entry.file_type() {
            Ok(ft) => ft,
            Err(_) => continue,
        };
        if !ft.is_dir() { continue; }
        directories.push(json!({ "name": name, "path": format!("{}/{}", dir_display.trim_end_matches('/'), name) }));
    }
    directories.sort_by(|a, b| a["name"].as_str().unwrap_or("").cmp(b["name"].as_str().unwrap_or("")));

    let result = json!({ "path": dir_display, "parent": parent, "directories": directories });
    cache.set(dir.to_string(), result.clone());
    Ok(result)
}
