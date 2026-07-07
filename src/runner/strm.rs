pub fn build_strm_content(format: &str, custom_prefix: &str, source_path: &str, relative_dir: &str, file_name: &str) -> String {
    let rel = if relative_dir.is_empty() {
        file_name.to_string()
    } else {
        format!("{}/{}", relative_dir, file_name)
    };
    match format {
        "absolute" => format!("{}/{}", source_path.trim_end_matches('/'), rel),
        "fileuri" => format!("file://{}/{}", source_path.trim_end_matches('/'), rel),
        "custom" => format!("{}/{}", custom_prefix.trim_end_matches('/'), rel),
        _ => rel,
    }
}
