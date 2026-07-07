use crate::models::Task;

pub fn build_strm_content(task: &Task, file_path: &str, relative_dir: &str, file_name: &str) -> String {
    match task.strm_format.as_str() {
        "absolute" => file_path.to_string(),
        "fileuri" => format!("file://{}", file_path),
        "custom" => {
            let rel_path = if relative_dir.is_empty() {
                file_name.to_string()
            } else {
                format!("{}/{}", relative_dir, file_name)
            };
            let prefix = task.custom_url_prefix.trim_end_matches('/');
            format!("{}/{}", prefix, rel_path)
        }
        "relative" | _ => {
            if relative_dir.is_empty() {
                file_name.to_string()
            } else {
                format!("{}/{}", relative_dir, file_name)
            }
        }
    }
}
