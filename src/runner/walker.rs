use std::collections::HashSet;
use tokio::sync::mpsc;

#[derive(Debug, Clone)]
pub struct FileEntry {
    pub file_path: String,
    pub relative_dir: String,
    pub file_name: String,
    pub is_media: bool,
    pub is_subtitle: bool,
}

pub async fn walk_files(
    tx: mpsc::Sender<FileEntry>,
    root: &str,
    extensions: &HashSet<String>,
    subtitles: &HashSet<String>,
    include_subtitles: bool,
) {
    let (sync_tx, mut sync_rx) = mpsc::channel::<FileEntry>(256);
    let root = root.to_string();
    let ext = extensions.clone();
    let sub = subtitles.clone();

    tokio::task::spawn_blocking(move || {
        let mut dirs = vec![(root, String::new())];
        #[cfg(unix)]
        let mut visited: HashSet<(u64, u64)> = HashSet::new(); // (dev, ino) for cycle detection

        while let Some((dir_path, rel_dir)) = dirs.pop() {
            let entries = match std::fs::read_dir(&dir_path) {
                Ok(e) => e,
                Err(_) => continue,
            };

            for entry in entries.flatten() {
                let name = entry.file_name();
                let name_str = name.to_string_lossy();
                if name_str.starts_with('.') {
                    continue;
                }

                let full_path = format!("{}/{}", dir_path, name_str);
                let rel = if rel_dir.is_empty() {
                    name_str.to_string()
                } else {
                    format!("{}/{}", rel_dir, name_str)
                };

                let metadata = match entry.metadata() {
                    Ok(m) => m,
                    Err(_) => continue,
                };

                if metadata.is_dir() {
                    #[cfg(unix)]
                    {
                        use std::os::unix::fs::MetadataExt;
                        let key = (metadata.dev(), metadata.ino());
                        if !visited.insert(key) {
                            continue; // symlink cycle detected
                        }
                    }
                    dirs.push((full_path, rel));
                } else if metadata.is_file() {
                    let file_name = name_str.to_string();
                    let is_media = super::has_extension(&file_name, &ext);
                    let is_subtitle = include_subtitles && super::has_extension(&file_name, &sub);

                    if is_media || is_subtitle {
                        let _ = sync_tx.blocking_send(FileEntry {
                            file_path: full_path,
                            relative_dir: rel_dir.clone(),
                            file_name,
                            is_media,
                            is_subtitle,
                        });
                    }
                }
            }
        }
    });

    while let Some(entry) = sync_rx.recv().await {
        if tx.send(entry).await.is_err() {
            break;
        }
    }
}
