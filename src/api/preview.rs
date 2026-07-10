use axum::{Router, Json, http::StatusCode};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::runner;
use crate::models::{DEFAULT_EXTENSIONS, DEFAULT_FORMAT};

pub fn routes() -> Router {
    Router::new().route("/", axum::routing::post(preview))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PreviewBody {
    source_path: String,
    #[serde(default = "default_extensions")]
    extensions: String,
    #[serde(default = "default_format")]
    strm_format: String,
    #[serde(default)]
    custom_url_prefix: String,
}

fn default_extensions() -> String { DEFAULT_EXTENSIONS.into() }
fn default_format() -> String { DEFAULT_FORMAT.into() }

async fn preview(Json(body): Json<PreviewBody>) -> Result<Json<Value>, StatusCode> {
    let source = std::path::Path::new(&body.source_path);
    if !source.exists() {
        return Err(StatusCode::NOT_FOUND);
    }

    let canonical = std::fs::canonicalize(source).map_err(|_| StatusCode::NOT_FOUND)?;
    let blocked = ["/etc", "/proc", "/sys", "/dev", "/root", "/boot", "/run"];
    let path_str = canonical.to_string_lossy();
    if blocked.iter().any(|b| path_str == *b || path_str.starts_with(&format!("{}/", b))) {
        return Err(StatusCode::FORBIDDEN);
    }

    let extensions = runner::build_extension_set(&body.extensions);
    let subtitles = runner::build_extension_set("srt,ass,ssa,sub,idx");
    let mut files = Vec::new();
    let mut file_count = 0i64;
    let mut subtitle_count = 0i64;

    if canonical.is_file() {
        let name = canonical.file_name().unwrap().to_string_lossy().to_string();
        if runner::has_extension(&name, &extensions) {
            let content = runner::strm::build_strm_content(&body.strm_format, &body.custom_url_prefix, &body.source_path, "", &name);
            files.push(json!({ "name": name, "strmContent": content }));
            file_count = 1;
        }
    } else {
        walk_preview(&canonical, "", &body, &extensions, &subtitles, &mut files, &mut file_count, &mut subtitle_count, 100);
    }

    Ok(Json(json!({
        "fileCount": file_count,
        "subtitleCount": subtitle_count,
        "files": files,
        "truncated": files.len() >= 100,
    })))
}

#[allow(clippy::too_many_arguments)]
fn walk_preview(
    dir: &std::path::Path,
    relative_dir: &str,
    body: &PreviewBody,
    extensions: &std::collections::HashSet<String>,
    subtitles: &std::collections::HashSet<String>,
    files: &mut Vec<Value>,
    file_count: &mut i64,
    subtitle_count: &mut i64,
    limit: usize,
) {
    if files.len() >= limit { return; }

    let entries = match std::fs::read_dir(dir) {
        Ok(e) => e,
        Err(_) => return,
    };

    for entry in entries.flatten() {
        if files.len() >= limit { return; }

        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') { continue; }

        let rel_dir = if relative_dir.is_empty() {
            name.clone()
        } else {
            format!("{}/{}", relative_dir, name)
        };

        let metadata = match entry.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };

        if metadata.is_dir() {
            walk_preview(&entry.path(), &rel_dir, body, extensions, subtitles, files, file_count, subtitle_count, limit);
        } else if metadata.is_file() {
            if runner::has_extension(&name, extensions) {
                let content = runner::strm::build_strm_content(&body.strm_format, &body.custom_url_prefix, &body.source_path, relative_dir, &name);
                files.push(json!({ "name": name, "strmContent": content }));
                *file_count += 1;
            } else if runner::has_extension(&name, subtitles) {
                *subtitle_count += 1;
            }
        }
    }
}
