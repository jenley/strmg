import express from 'express';
import cors from 'cors';
import http from 'node:http';
import path from 'node:path';
import multer from 'multer';
import { createAuthContext } from './auth.js';
import { createAppConfigManager } from './config.js';
import { createDatabase, createTables, createSettingsStore } from './db.js';
import { mountApiRoutes } from './routes/index.js';
import { createBackupService } from './services/backupService.js';
import { createFileManager } from './services/fileManager.js';
import { createFileWatcher } from './services/fileWatcher.js';
import { createMaintenanceService } from './services/maintenance.js';
import { createTaskRunner } from './services/taskRunner.js';
import { createRunStore } from './stores/runStore.js';
import { createTaskStore } from './stores/taskStore.js';
import { createRunEventHub } from './ws/runEvents.js';
import { formatError } from './utils/errors.js';
import { hashValue, hashPassword } from './utils/id.js';
import { sanitizeText } from './utils/validators.js';
import {
  DEFAULT_ADMIN_PASSWORD, DEFAULT_ADMIN_USERNAME,
  DEFAULT_DOWNLOAD_EXTENSIONS, DEFAULT_SUBTITLE_EXTENSIONS,
  DEFAULT_LOG_CLEANUP_ENABLED, DEFAULT_LOG_RETENTION_DAYS, DEFAULT_TIMEZONE,
  DEFAULT_MAX_RUN_HISTORY, RESET_ADMIN_PASSWORD, ENV_PORT, resolveProjectPaths,
} from './constants.js';

export function createServer(projectRoot) {
  const { databasePath, publicPath } = resolveProjectPaths(projectRoot);
  const app = express();
  const server = http.createServer(app);
  const db = createDatabase(databasePath);
  const { getSetting, setSetting } = createSettingsStore(db);
  createTables(db);

  const auth = createAuthContext({ getSetting, setSetting });
  const activeRuns = new Set();
  let runtimePort = ENV_PORT;

  const appConfig = createAppConfigManager({
    getSetting, setSetting, envPort: ENV_PORT,
    defaultLogCleanupEnabled: DEFAULT_LOG_CLEANUP_ENABLED,
    defaultLogRetentionDays: DEFAULT_LOG_RETENTION_DAYS,
    defaultMaxRunHistory: DEFAULT_MAX_RUN_HISTORY,
    defaultTimezone: DEFAULT_TIMEZONE,
    getRuntimePort: () => runtimePort,
    onApply: () => { taskRunner?.rescheduleTasks(); fileWatcher?.rescheduleWatchers(); },
  });
  appConfig.ensureAppSettings();

  const runStore = createRunStore({
    db,
    getMaxRunHistory: appConfig.getMaxRunHistory,
    getLogCleanupEnabled: appConfig.getLogCleanupEnabled,
    getLogRetentionDays: appConfig.getLogRetentionDays,
  });

  const runEvents = createRunEventHub({
    getSetting,
    getRunById: (id) => runStore.getRunById(id),
    hashValue, sanitizeText,
  });

  const maintenance = createMaintenanceService({
    cleanupExpiredRuns: runStore.cleanupExpiredRuns,
    getConfiguredTimezone: appConfig.getConfiguredTimezone,
  });

  // taskStore needs scheduleTask/stopScheduledTask from taskRunner (late binding)
  let taskStore;

  const taskRunner = createTaskRunner({
    activeRuns,
    defaultDownloadExtensions: DEFAULT_DOWNLOAD_EXTENSIONS,
    defaultSubtitleExtensions: DEFAULT_SUBTITLE_EXTENSIONS,
    formatError,
    getConfiguredTimezone: appConfig.getConfiguredTimezone,
    getTaskById: (id) => taskStore.getTaskById(id),
    loadTasks: () => taskStore.loadTasks(),
    updateTaskLastRunAt: (id, v) => taskStore.updateTaskLastRunAt(id, v),
    createRunRecord: runStore.createRunRecord,
    updateRunRecord: runStore.updateRunRecord,
    appendRunLog: runStore.appendRunLog,
    broadcastRunSnapshot: runEvents.broadcastRunSnapshot,
    broadcastRunPatch: runEvents.broadcastRunPatch,
    startMaintenanceJobs: maintenance.startMaintenanceJobs,
  });

  taskStore = createTaskStore({
    db,
    scheduleTask: taskRunner.scheduleTask,
    stopScheduledTask: taskRunner.stopScheduledTask,
  });

  const fileManager = createFileManager({
    loadTasks: () => taskStore.loadTasks(),
    formatError,
  });

  const fileWatcher = createFileWatcher({
    getTaskById: (id) => taskStore.getTaskById(id),
    loadTasks: () => taskStore.loadTasks(),
    formatError,
    getConfiguredTimezone: appConfig.getConfiguredTimezone,
    defaultDownloadExtensions: DEFAULT_DOWNLOAD_EXTENSIONS,
    defaultSubtitleExtensions: DEFAULT_SUBTITLE_EXTENSIONS,
    broadcastFileChange: runEvents.broadcastFileChange,
  });

  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

  const backupService = createBackupService({
    db,
    loadTasks: () => taskStore.loadTasks(),
    createTaskRecord: taskStore.createTaskRecord,
    normalizeTaskPayload: taskStore.normalizeTaskPayload,
    stopAllScheduledTasks: taskRunner.stopAllScheduledTasks,
    scheduleTask: taskRunner.scheduleTask,
    cleanupExpiredRuns: runStore.cleanupExpiredRuns,
    getAppConfigPayload: appConfig.getAppConfigPayload,
    normalizeAppConfigPayload: appConfig.normalizeAppConfigPayload,
    applyAppConfig: appConfig.applyAppConfig,
  });

  // 中间件
  app.use(cors());
  app.use(express.json({ limit: '2mb' }));

  // 初始化管理员密码
  if (!getSetting('admin_password_hash')) {
    setSetting('admin_password_hash', hashPassword(DEFAULT_ADMIN_PASSWORD));
  }
  if (RESET_ADMIN_PASSWORD) {
    setSetting('admin_password_hash', hashPassword(DEFAULT_ADMIN_PASSWORD));
    setSetting('force_password_change', '1');
    setSetting('session_token_hash', '');
    console.warn('Admin password was reset. Remove RESET_ADMIN_PASSWORD after login.');
  }
  if (!getSetting('force_password_change')) setSetting('force_password_change', '1');
  if (!getSetting('session_token_hash')) setSetting('session_token_hash', '');

  // 挂载路由
  const logDir = path.join(projectRoot, 'data', 'logs');
  mountApiRoutes(app, {
    activeRuns, auth, appConfig, defaultAdminUsername: DEFAULT_ADMIN_USERNAME,
    formatError, taskStore, runStore, taskRunner, fileWatcher, fileManager, upload, backupService,
    getSetting, logDir,
  });

  // 静态文件
  app.use(express.static(publicPath));
  app.get('/{*path}', (_req, res) => {
    res.sendFile('index.html', { root: publicPath });
  });

  // 启动调度
  maintenance.startMaintenanceJobs();
  taskStore.loadTasks().forEach(taskRunner.scheduleTask);
  fileWatcher.rescheduleWatchers();

  // WebSocket
  server.on('upgrade', runEvents.handleWebSocketUpgrade);

  return { app, server, port: runtimePort };
}
