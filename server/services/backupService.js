import { now } from '../utils/time.js';

export function createBackupService(deps) {
  const { db, loadTasks, createTaskRecord, normalizeTaskPayload, stopAllScheduledTasks, scheduleTask, cleanupExpiredRuns, getAppConfigPayload, normalizeAppConfigPayload, applyAppConfig } = deps;

  function buildBackupPayload() {
    return {
      version: '1.0.0',
      exportedAt: now(),
      appConfig: getAppConfigPayload(),
      tasks: loadTasks().map(t => ({
        id: t.id, name: t.name, sourcePath: t.sourcePath, targetPath: t.targetPath,
        cron: t.cron, maxConcurrency: t.maxConcurrency, downloadExtensions: t.downloadExtensions,
        downloadSubtitles: t.downloadSubtitles, overwriteExisting: t.overwriteExisting,
        enabled: t.enabled, strmFormat: t.strmFormat, customUrlPrefix: t.customUrlPrefix,
        deleteOrphaned: t.deleteOrphaned,
        watchEnabled: t.watchEnabled,
      })),
    };
  }

  async function restoreBackupPayload(payload) {
    stopAllScheduledTasks();

    db.transaction(() => {
      db.prepare('DELETE FROM run_logs').run();
      db.prepare('DELETE FROM runs').run();
      db.prepare('DELETE FROM tasks').run();
    })();

    let restoredTasks = 0;
    for (const task of (payload.tasks || [])) {
      const { errors, task: normalized } = normalizeTaskPayload(task);
      if (!errors.length) {
        createTaskRecord(normalized);
        restoredTasks++;
      }
    }

    if (payload.appConfig) {
      const { errors, config } = normalizeAppConfigPayload(payload.appConfig);
      if (!errors.length) applyAppConfig(config);
    }

    loadTasks().forEach(scheduleTask);
    return { restoredTasks };
  }

  return { buildBackupPayload, restoreBackupPayload };
}
