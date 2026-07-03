import path from 'node:path';

export const DEFAULT_ADMIN_USERNAME = 'admin';
export const DEFAULT_ADMIN_PASSWORD = '';
export const DEFAULT_DOWNLOAD_EXTENSIONS = 'mp4,mkv,flac,mp3,wav,avi,ts,rmvb,wmv';
export const DEFAULT_SUBTITLE_EXTENSIONS = 'srt,ass,ssa,idx';
export const DEFAULT_LOG_CLEANUP_ENABLED = true;
export const DEFAULT_LOG_RETENTION_DAYS = 30;
export const DEFAULT_TIMEZONE = 'Asia/Shanghai';
export const DEFAULT_MAX_RUN_HISTORY = 500;

export const ENV_PORT = Number.parseInt(process.env.PORT, 10) || 4200;
export const ENV_DATABASE_PATH = process.env.DATABASE_PATH || '';
export const RESET_ADMIN_PASSWORD = process.env.RESET_ADMIN_PASSWORD === 'true';

export function resolveProjectPaths(projectRoot) {
  return {
    databasePath: ENV_DATABASE_PATH || path.join(projectRoot, 'data', 'database.sqlite'),
    publicPath: path.join(projectRoot, 'public'),
  };
}
