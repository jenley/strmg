import { createAuthRouter } from './auth.routes.js';
import { createConfigRouter } from './config.routes.js';
import { createTasksRouter } from './tasks.routes.js';
import { createRunsRouter } from './runs.routes.js';
import { createFilesRouter } from './files.routes.js';
import { createBackupRouter } from './backup.routes.js';
import { createBrowseRouter } from './browse.routes.js';
import { createPreviewRouter } from './preview.routes.js';
import { createContainerRouter } from './container.routes.js';
import { DEFAULT_DOWNLOAD_EXTENSIONS, DEFAULT_SUBTITLE_EXTENSIONS } from '../constants.js';

export function mountApiRoutes(app, ctx) {
  const {
    activeRuns, auth, appConfig, defaultAdminUsername,
    formatError, taskStore, runStore, taskRunner, fileWatcher, fileManager, upload,
    backupService, getSetting, logDir,
  } = ctx;

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, runningTasks: Array.from(activeRuns) });
  });

  app.use('/api/auth', createAuthRouter({
    defaultAdminUsername,
    requireAuth: auth.requireAuth,
    shouldForcePasswordChange: auth.shouldForcePasswordChange,
    verifyPassword: auth.verifyPassword,
    setAdminPassword: auth.setAdminPassword,
    issueSession: auth.issueSession,
    clearSession: auth.clearSession,
  }));

  app.use('/api/config', createConfigRouter({
    requireAuth: auth.requireAuth,
    getAppConfigPayload: appConfig.getAppConfigPayload,
    normalizeAppConfigPayload: appConfig.normalizeAppConfigPayload,
    applyAppConfig: appConfig.applyAppConfig,
  }));

  app.use('/api/tasks', createTasksRouter({
    requireAuth: auth.requireAuth,
    loadTasks: () => taskStore.loadTasks(),
    getTaskById: (id) => taskStore.getTaskById(id),
    normalizeTaskPayload: taskStore.normalizeTaskPayload,
    createTaskRecord: taskStore.createTaskRecord,
    updateTaskRecord: taskStore.updateTaskRecord,
    removeTaskRecord: taskStore.removeTaskRecord,
    scheduleTask: taskRunner.scheduleTask,
    stopScheduledTask: taskRunner.stopScheduledTask,
    startTaskRun: taskRunner.startTaskRun,
    loadRunsByTask: (id) => runStore.loadRunsByTask(id),
    startWatching: fileWatcher.startWatching,
    stopWatching: fileWatcher.stopWatching,
    onTaskChange: fileManager.invalidateRootsCache,
  }));

  app.use('/api/runs', createRunsRouter({
    requireAuth: auth.requireAuth,
    loadRuns: () => runStore.loadRuns(),
    loadRunsPaginated: (opts) => runStore.loadRunsPaginated(opts),
    getRunById: (id) => runStore.getRunById(id),
    deleteRunRecords: runStore.deleteRunRecords,
    clearAllRuns: runStore.clearAllRuns,
  }));

  app.use('/api/files', createFilesRouter({
    requireAuth: auth.requireAuth,
    buildManagedFilesPayload: fileManager.buildManagedFilesPayload,
    readStrmContent: fileManager.readStrmContent,
    deleteEntry: fileManager.deleteEntry,
    deleteEntries: fileManager.deleteEntries,
  }));

  app.use('/api/backup', createBackupRouter({
    requireAuth: auth.requireAuth,
    upload,
    buildBackupPayload: backupService.buildBackupPayload,
    restoreBackupPayload: backupService.restoreBackupPayload,
    formatError,
  }));

  app.use('/api/browse', createBrowseRouter({
    requireAuth: auth.requireAuth,
    getSetting,
  }));

  app.use('/api/preview', createPreviewRouter({
    requireAuth: auth.requireAuth,
    defaultDownloadExtensions: DEFAULT_DOWNLOAD_EXTENSIONS,
    defaultSubtitleExtensions: DEFAULT_SUBTITLE_EXTENSIONS,
  }));

  app.use('/api/container', createContainerRouter({
    requireAuth: auth.requireAuth,
    logDir,
  }));
}
