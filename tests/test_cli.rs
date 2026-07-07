use clap::Parser;

#[test]
fn test_parse_run_single_task() {
    let args = strmg::cli::Cli::try_parse_from(["strmg", "run", "42"]).unwrap();
    match args.command {
        strmg::cli::Command::Run { task_id, all, dry } => {
            assert_eq!(task_id, Some(42));
            assert!(!all);
            assert!(!dry);
        }
        _ => panic!("Expected Run command"),
    }
}

#[test]
fn test_parse_run_all() {
    let args = strmg::cli::Cli::try_parse_from(["strmg", "run", "--all"]).unwrap();
    match args.command {
        strmg::cli::Command::Run { task_id, all, dry } => {
            assert!(task_id.is_none());
            assert!(all);
            assert!(!dry);
        }
        _ => panic!("Expected Run command"),
    }
}

#[test]
fn test_parse_run_dry() {
    let args = strmg::cli::Cli::try_parse_from(["strmg", "run", "1", "--dry"]).unwrap();
    match args.command {
        strmg::cli::Command::Run { task_id, all, dry } => {
            assert_eq!(task_id, Some(1));
            assert!(dry);
        }
        _ => panic!("Expected Run command"),
    }
}

#[test]
fn test_parse_list() {
    let args = strmg::cli::Cli::try_parse_from(["strmg", "list"]).unwrap();
    match args.command {
        strmg::cli::Command::List => {}
        _ => panic!("Expected List command"),
    }
}

#[test]
fn test_parse_version() {
    let args = strmg::cli::Cli::try_parse_from(["strmg", "version"]).unwrap();
    match args.command {
        strmg::cli::Command::Version => {}
        _ => panic!("Expected Version command"),
    }
}

#[test]
fn test_parse_serve() {
    let args = strmg::cli::Cli::try_parse_from(["strmg", "serve"]).unwrap();
    match args.command {
        strmg::cli::Command::Serve { config } => {
            assert!(config.is_none());
        }
        _ => panic!("Expected Serve command"),
    }
}

#[test]
fn test_parse_serve_with_config() {
    let args = strmg::cli::Cli::try_parse_from(["strmg", "serve", "--config", "/app/config.toml"]).unwrap();
    match args.command {
        strmg::cli::Command::Serve { config } => {
            assert_eq!(config.as_deref(), Some("/app/config.toml"));
        }
        _ => panic!("Expected Serve command"),
    }
}
