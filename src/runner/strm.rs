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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn relative_format_root() {
        assert_eq!(build_strm_content("relative", "", "/media", "", "movie.mkv"), "movie.mkv");
    }

    #[test]
    fn relative_format_subdir() {
        assert_eq!(build_strm_content("relative", "", "/media", "movies", "movie.mkv"), "movies/movie.mkv");
    }

    #[test]
    fn absolute_format() {
        assert_eq!(build_strm_content("absolute", "", "/media/movies", "", "movie.mkv"), "/media/movies/movie.mkv");
    }

    #[test]
    fn absolute_format_trailing_slash() {
        assert_eq!(build_strm_content("absolute", "", "/media/movies/", "", "movie.mkv"), "/media/movies/movie.mkv");
    }

    #[test]
    fn fileuri_format() {
        assert_eq!(build_strm_content("fileuri", "", "/media/movies", "", "movie.mkv"), "file:///media/movies/movie.mkv");
    }

    #[test]
    fn custom_format() {
        assert_eq!(build_strm_content("custom", "https://nas.local/media", "", "movies", "movie.mkv"), "https://nas.local/media/movies/movie.mkv");
    }

    #[test]
    fn custom_format_trailing_slash() {
        assert_eq!(build_strm_content("custom", "https://nas.local/media/", "", "movies", "movie.mkv"), "https://nas.local/media/movies/movie.mkv");
    }

    #[test]
    fn unknown_format_defaults_to_relative() {
        assert_eq!(build_strm_content("unknown", "", "/media", "", "movie.mkv"), "movie.mkv");
    }
}
