use clap::{Parser, Subcommand};

#[derive(Parser, Debug)]
#[command(name = "strmg", version, about = "STRM file generator for Jellyfin/Emby")]
pub struct Cli {
    #[command(subcommand)]
    pub command: Command,
}

#[derive(Subcommand, Debug)]
pub enum Command {
    /// Start web server + scheduler + file watcher (main mode)
    Serve {
        /// Path to config.toml
        #[arg(long)]
        config: Option<String>,
    },
    /// Execute tasks and exit
    Run {
        /// Task ID to execute
        task_id: Option<i64>,
        /// Execute all enabled tasks
        #[arg(long)]
        all: bool,
        /// Preview mode — don't write files
        #[arg(long)]
        dry: bool,
    },
    /// List all tasks
    List,
    /// Print version
    Version,
}
