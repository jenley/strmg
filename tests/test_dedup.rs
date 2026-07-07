#[test]
fn test_clean_basename_strips_resolution() {
    assert_eq!(strmg::runner::dedup::clean_basename("Movie.2024.1080p.BluRay"), "Movie.2024");
    assert_eq!(strmg::runner::dedup::clean_basename("Movie.2024.2160p.WEB-DL"), "Movie.2024");
}

#[test]
fn test_clean_basename_strips_codec() {
    assert_eq!(strmg::runner::dedup::clean_basename("Movie.x264-GROUP"), "Movie-GROUP");
    assert_eq!(strmg::runner::dedup::clean_basename("Movie.x265-GROUP"), "Movie-GROUP");
    assert_eq!(strmg::runner::dedup::clean_basename("Movie.HEVC-GROUP"), "Movie-GROUP");
}

#[test]
fn test_clean_basename_strips_source() {
    assert_eq!(strmg::runner::dedup::clean_basename("Movie.BluRay-GROUP"), "Movie-GROUP");
    assert_eq!(strmg::runner::dedup::clean_basename("Movie.WEB-DL-GROUP"), "Movie-GROUP");
    assert_eq!(strmg::runner::dedup::clean_basename("Movie.HDTV-GROUP"), "Movie-GROUP");
}

#[test]
fn test_clean_basename_no_change() {
    assert_eq!(strmg::runner::dedup::clean_basename("SimpleMovie"), "SimpleMovie");
}

#[test]
fn test_detect_duplicates_groups_by_size() {
    use strmg::runner::walker::FileEntry;

    let entries = vec![
        FileEntry {
            file_path: "/src/movie1.mp4".into(),
            relative_dir: String::new(),
            file_name: "Movie.2024.1080p.BluRay.x264-GROUP.mp4".into(),
            is_media: true,
            is_subtitle: false,
            file_size: 1_500_000_000,
        },
        FileEntry {
            file_path: "/src/movie2.mp4".into(),
            relative_dir: String::new(),
            file_name: "Movie.2024.2160p.WEB-DL.x265-GROUP.mp4".into(),
            is_media: true,
            is_subtitle: false,
            file_size: 1_500_000_000,
        },
        FileEntry {
            file_path: "/src/other.mp4".into(),
            relative_dir: String::new(),
            file_name: "OtherMovie.2024.mp4".into(),
            is_media: true,
            is_subtitle: false,
            file_size: 500_000_000,
        },
    ];

    let groups = strmg::runner::dedup::detect_duplicates(&entries);
    assert_eq!(groups.len(), 1);
    assert_eq!(groups[0].files.len(), 2);
    assert!(groups[0].reason.contains("1500000000"));
}
