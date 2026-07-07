use std::collections::HashSet;
use tokio::sync::mpsc;

#[derive(Debug, Clone)]
pub struct FileEntry {
    pub file_path: String,
    pub relative_dir: String,
    pub file_name: String,
    pub is_media: bool,
    pub is_subtitle: bool,
    pub file_size: u64,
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
        let pool = rayon::ThreadPoolBuilder::new().num_threads(4).build().unwrap();
        pool.scope(|s| {
            walk_dir_scoped(s, &root, "", &ext, &sub, include_subtitles, &sync_tx);
        });
    });

    while let Some(entry) = sync_rx.recv().await {
        if tx.send(entry).await.is_err() {
            break;
        }
    }
}

fn walk_dir_scoped<'a>(
    s: &rayon::Scope<'a>,
    dir_path: &'a str,
    relative_dir: &'a str,
    extensions: &'a HashSet<String>,
    subtitles: &'a HashSet<String>,
    include_subtitles: bool,
    tx: &'a mpsc::Sender<FileEntry>,
) {
    let entries = match std::fs::read_dir(dir_path) {
        Ok(e) => e,
        Err(_) => return,
    };

    for entry in entries.flatten() {
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if name_str.starts_with('.') {
            continue;
        }

        let full_path = format!("{}/{}", dir_path, name_str);
        let rel_dir = if relative_dir.is_empty() {
            name_str.to_string()
        } else {
            format!("{}/{}", relative_dir, name_str)
        };

        let metadata = match entry.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };

        if metadata.is_dir() {
            let fp = full_path.clone();
            let rd = rel_dir.clone();
            s.spawn(move |s| {
                let fp: &'a str = Box::leak(fp.into_boxed_str());
                let rd: &'a str = Box::leak(rd.into_boxed_str());
                walk_dir_scoped(s, fp, rd, extensions, subtitles, include_subtitles, tx);
            });
        } else if metadata.is_file() {
            let file_name = name_str.to_string();
            let is_media = super::has_extension(&file_name, extensions);
            let is_subtitle = include_subtitles && super::has_extension(&file_name, subtitles);

            if is_media || is_subtitle {
                let entry = FileEntry {
                    file_path: full_path,
                    relative_dir: relative_dir.to_string(),
                    file_name,
                    is_media,
                    is_subtitle,
                    file_size: metadata.len(),
                };
                let _ = tx.blocking_send(entry);
            }
        }
    }
}
