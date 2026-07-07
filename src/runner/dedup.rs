use std::collections::HashMap;
use regex::Regex;
use lazy_static::lazy_static;
use crate::runner::walker::FileEntry;

#[derive(Debug, Clone)]
pub struct DuplicateGroup {
    pub size: u64,
    pub files: Vec<String>,
    pub reason: String,
}

lazy_static! {
    static ref RESOLUTION_RE: Regex = Regex::new(r"(?i)\.?(2160p|1080p|720p|480p|4k)").unwrap();
    static ref CODEC_RE: Regex = Regex::new(r"(?i)\.?(x264|x265|h\.?264|h\.?265|hevc|avc)").unwrap();
    static ref SOURCE_RE: Regex = Regex::new(r"(?i)\.?(bluray|blu-ray|web-dl|webrip|hdtv|dvdrip|remux)").unwrap();
}

pub fn clean_basename(name: &str) -> String {
    let mut result = name.to_string();
    result = RESOLUTION_RE.replace_all(&result, "").to_string();
    result = CODEC_RE.replace_all(&result, "").to_string();
    result = SOURCE_RE.replace_all(&result, "").to_string();
    while result.contains("..") {
        result = result.replace("..", ".");
    }
    result.trim_matches('.').trim().to_string()
}

pub fn detect_duplicates(entries: &[FileEntry]) -> Vec<DuplicateGroup> {
    let mut by_size: HashMap<u64, Vec<&FileEntry>> = HashMap::new();
    for entry in entries {
        if entry.is_media && entry.file_size > 0 {
            by_size.entry(entry.file_size).or_default().push(entry);
        }
    }

    let mut groups = Vec::new();
    for (size, files) in by_size {
        if files.len() < 2 { continue; }

        let cleaned: Vec<(&FileEntry, String)> = files.iter()
            .map(|f| {
                let base = f.file_name.rfind('.').map(|i| &f.file_name[..i]).unwrap_or(&f.file_name);
                (*f, clean_basename(base))
            })
            .collect();

        let mut by_clean: HashMap<String, Vec<&FileEntry>> = HashMap::new();
        for (entry, clean) in &cleaned {
            by_clean.entry(clean.clone()).or_default().push(entry);
        }

        for (clean_name, group_files) in by_clean {
            if group_files.len() < 2 { continue; }
            groups.push(DuplicateGroup {
                size,
                files: group_files.iter().map(|f| f.file_path.clone()).collect(),
                reason: format!("相同大小 {} 字节 + 相似文件名 \"{}\"", size, clean_name),
            });
        }
    }

    groups
}
