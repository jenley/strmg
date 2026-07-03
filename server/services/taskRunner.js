import fs from 'node:fs';
import path from 'node:path';
import cron from 'node-cron';
import { generateId } from '../utils/id.js';
import { isSafePathPart } from '../utils/paths.js';
import { now } from '../utils/time.js';
import { buildExtensionSet, hasExtension } from './extensions.js';

export function createTaskRunner(options) {
  const {
    activeRuns, defaultDownloadExtensions, defaultSubtitleExtensions,
    formatError, getConfiguredTimezone,
    getTaskById, loadTasks, updateTaskLastRunAt,
    createRunRecord, updateRunRecord, appendRunLog,
    broadcastRunSnapshot, broadcastRunPatch, startMaintenanceJobs,
  } = options;

  const scheduledJobs = new Map();

  // ===== 调度 =====

  function scheduleTask(task) {
    stopScheduledTask(task.id);
    if (!task.enabled || !task.cron || !cron.validate(task.cron)) return;
    const job = cron.schedule(task.cron, () => {
      startTaskRun(task.id, 'schedule').catch(err => console.error(`Scheduled task ${task.id} failed:`, err));
    }, { timezone: getConfiguredTimezone() });
    scheduledJobs.set(task.id, job);
  }

  function rescheduleTasks() {
    loadTasks().forEach(scheduleTask);
    startMaintenanceJobs();
  }

  function stopScheduledTask(taskId) {
    const existing = scheduledJobs.get(taskId);
    if (existing) { existing.stop(); scheduledJobs.delete(taskId); }
  }

  function stopAllScheduledTasks() {
    Array.from(scheduledJobs.keys()).forEach(stopScheduledTask);
  }

  // ===== 运行记录广播 =====

  function updateRunRecordAndBroadcast(runId, values, appendedDetails = []) {
    updateRunRecord(runId, values);
    const patch = {};
    if ('completed_at' in values) patch.completedAt = values.completed_at;
    if ('status' in values) patch.status = values.status;
    if ('message' in values) patch.message = values.message;
    if ('processed_count' in values) patch.processedCount = Number(values.processed_count || 0);
    if ('subtitle_count' in values) patch.subtitleCount = Number(values.subtitle_count || 0);
    if ('skipped_count' in values) patch.skippedCount = Number(values.skipped_count || 0);
    if ('failure_count' in values) patch.failureCount = Number(values.failure_count || 0);
    if (appendedDetails.length) patch.details = appendedDetails;
    broadcastRunPatch(runId, patch);
  }

  // ===== 任务执行 =====

  async function startTaskRun(taskId, triggerType) {
    const task = getTaskById(taskId);
    if (!task) { const e = new Error('任务不存在。'); e.status = 404; throw e; }
    if (!task.enabled && triggerType === 'schedule') return null;
    if (!task.enabled) { const e = new Error('任务已禁用。'); e.status = 409; throw e; }
    if (activeRuns.has(task.id)) {
      if (triggerType === 'schedule') return null;
      const e = new Error('任务运行中。'); e.status = 409; throw e;
    }

    const run = {
      id: generateId(task.id), taskId: task.id, taskName: task.name,
      triggerType, startedAt: now(), completedAt: null, status: 'running',
      message: triggerType === 'manual' ? '手动触发，执行中。' : '定时触发，执行中。',
      details: [], processedCount: 0, subtitleCount: 0, skippedCount: 0, failureCount: 0,
    };
    createRunRecord(run);
    broadcastRunSnapshot(run.id);
    activeRuns.add(task.id);

    executeTaskRun(task, run).finally(() => activeRuns.delete(task.id));
    return run;
  }

  async function executeTaskRun(task, run) {
    const details = [];
    const summary = { processedCount: 0, subtitleCount: 0, skippedCount: 0, failureCount: 0 };
    const progress = createRunProgress(run.id, details, summary);
    const extensionSet = buildExtensionSet(task.downloadExtensions);
    const subtitleSet = buildExtensionSet(defaultSubtitleExtensions);

    try {
      await fs.promises.mkdir(task.targetPath, { recursive: true });

      // 收集源文件的相对路径集合 (用于孤立文件检测)
      const sourceFileNames = new Set();

      const stat = await fs.promises.stat(task.sourcePath);
      if (stat.isFile()) {
        await processFile({ task, filePath: task.sourcePath, relativeDir: '', progress, extensionSet, subtitleSet, sourceFileNames });
      } else {
        await scanDirectory({ task, dirPath: task.sourcePath, relativeDir: '', progress, extensionSet, subtitleSet, sourceFileNames });
      }

      // 清理孤立文件
      if (task.deleteOrphaned) {
        await cleanOrphanedFiles({ task, sourceFileNames, progress, extensionSet, subtitleSet });
      }

      const completedAt = now();
      progress.flush();
      updateRunRecordAndBroadcast(run.id, {
        completed_at: completedAt,
        status: summary.failureCount > 0 ? 'error' : 'success',
        message: summary.failureCount > 0
          ? `完成，${summary.failureCount} 个失败`
          : `完成，生成 ${summary.processedCount} 个 STRM，字幕 ${summary.subtitleCount} 个`,
        details: JSON.stringify(details.slice(0, 300)),
        processed_count: summary.processedCount,
        subtitle_count: summary.subtitleCount,
        skipped_count: summary.skippedCount,
        failure_count: summary.failureCount,
      });
      updateTaskLastRunAt(task.id, completedAt);
    } catch (error) {
      progress.flush();
      updateRunRecordAndBroadcast(run.id, {
        completed_at: now(), status: 'error', message: formatError(error),
        details: JSON.stringify(details.slice(0, 300)),
        processed_count: summary.processedCount, subtitle_count: summary.subtitleCount,
        skipped_count: summary.skippedCount, failure_count: 1,
      });
    }
  }

  async function scanDirectory({ task, dirPath, relativeDir, progress, extensionSet, subtitleSet, sourceFileNames }) {
    const entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      if (!isSafePathPart(entry.name)) continue;
      const fullPath = path.join(dirPath, entry.name);
      const relDir = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        await scanDirectory({ task, dirPath: fullPath, relativeDir: relDir, progress, extensionSet, subtitleSet, sourceFileNames });
      } else if (entry.isFile()) {
        // 记录源文件名 (不含扩展名, 用于匹配 .strm)
        const baseName = entry.name.replace(/\.[^.]+$/i, '');
        if (hasExtension(entry.name, extensionSet) || (hasExtension(entry.name, subtitleSet) && task.downloadSubtitles)) {
          sourceFileNames.add(relativeDir ? `${relativeDir}/${baseName}` : baseName);
        }
        await processFile({ task, filePath: fullPath, relativeDir, progress, extensionSet, subtitleSet, sourceFileNames });
      }
    }
  }

  async function processFile({ task, filePath, relativeDir, progress, extensionSet, subtitleSet }) {
    const fileName = path.basename(filePath);

    // 字幕文件处理
    if (hasExtension(fileName, subtitleSet) && task.downloadSubtitles) {
      const targetDir = path.join(task.targetPath, relativeDir);
      await fs.promises.mkdir(targetDir, { recursive: true });
      const targetPath = path.join(targetDir, fileName);
      if (!task.overwriteExisting && await fileExists(targetPath)) {
        progress.summary.skippedCount++;
        progress.addDetail(`${fileName} 字幕已存在，跳过`);
        return;
      }
      await fs.promises.copyFile(filePath, targetPath);
      progress.summary.subtitleCount++;
      progress.addDetail(`${fileName} 字幕复制成功`);
      return;
    }

    // 媒体文件 → 生成 STRM
    if (!hasExtension(fileName, extensionSet)) return;

    const targetDir = path.join(task.targetPath, relativeDir);
    await fs.promises.mkdir(targetDir, { recursive: true });
    const strmName = fileName.replace(/\.[^.]+$/i, '.strm');
    const strmPath = path.join(targetDir, strmName);

    if (!task.overwriteExisting && await fileExists(strmPath)) {
      progress.summary.skippedCount++;
      progress.addDetail(`${strmName} 已存在，跳过`);
      return;
    }

    const strmContent = buildStrmContent({ task, filePath, relativeDir, fileName });
    await fs.promises.writeFile(strmPath, strmContent, 'utf8');
    progress.summary.processedCount++;
    progress.addDetail(`${strmName} 创建成功`);
  }

  function buildStrmContent({ task, filePath, relativeDir, fileName }) {
    switch (task.strmFormat) {
      case 'absolute':
        return filePath;
      case 'fileuri':
        return `file://${filePath}`;
      case 'custom': {
        const relPath = relativeDir ? `${relativeDir}/${fileName}` : fileName;
        const prefix = task.customUrlPrefix.replace(/\/+$/, '');
        return `${prefix}/${relPath}`;
      }
      case 'relative':
      default: {
        return relativeDir ? `${relativeDir}/${fileName}` : fileName;
      }
    }
  }

  // ===== 孤立文件清理 =====

  async function cleanOrphanedFiles({ task, sourceFileNames, progress, extensionSet, subtitleSet }) {
    const allExtensions = new Set([...extensionSet, ...subtitleSet, 'strm']);
    let deletedCount = 0;

    async function cleanDir(dirPath, relativeDir) {
      let entries;
      try {
        entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
      } catch {
        return;
      }

      for (const entry of entries) {
        if (!isSafePathPart(entry.name)) continue;
        const fullPath = path.join(dirPath, entry.name);
        const relDir = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;

        if (entry.isDirectory()) {
          await cleanDir(fullPath, relDir);
          // 删除空目录
          try {
            const remaining = await fs.promises.readdir(fullPath);
            if (remaining.length === 0) {
              await fs.promises.rmdir(fullPath);
              progress.addDetail(`删除空目录 ${relDir}`);
            }
          } catch {}
          continue;
        }

        if (!entry.isFile()) continue;

        const ext = path.extname(entry.name).replace('.', '').toLowerCase();
        if (ext !== 'strm' && !subtitleSet.has(ext)) continue;

        // 获取对应的源文件名 (不含扩展名)
        const baseName = entry.name.replace(/\.[^.]+$/i, '');
        const sourceKey = relativeDir ? `${relativeDir}/${baseName}` : baseName;

        if (!sourceFileNames.has(sourceKey)) {
          try {
            await fs.promises.unlink(fullPath);
            deletedCount++;
            progress.addDetail(`清理孤立文件 ${relDir}`);
          } catch (err) {
            progress.addDetail(`清理失败 ${relDir}: ${err.message}`);
          }
        }
      }
    }

    await cleanDir(task.targetPath, '');
    if (deletedCount > 0) {
      progress.addDetail(`共清理 ${deletedCount} 个孤立文件`);
    }
  }

  // ===== 进度管理 =====

  function createRunProgress(runId, details, summary) {
    let timer = null;
    let pendingDetails = [];
    const write = () => {
      const appended = pendingDetails;
      pendingDetails = [];
      updateRunRecordAndBroadcast(runId, {
        details: JSON.stringify(details.slice(0, 300)),
        processed_count: summary.processedCount, subtitle_count: summary.subtitleCount,
        skipped_count: summary.skippedCount, failure_count: summary.failureCount,
      }, appended);
    };
    return {
      details, summary,
      addDetail(message) {
        const timed = `${formatLogTimestamp()} ${message}`;
        details.push(timed);
        pendingDetails.push(timed);
        appendRunLog(runId, timed);
        this.changed();
      },
      changed() { if (!timer) timer = setTimeout(() => { timer = null; write(); }, 300); },
      flush() { if (timer) { clearTimeout(timer); timer = null; } write(); },
    };
  }

  function formatLogTimestamp() {
    const parts = new Intl.DateTimeFormat('zh-CN', {
      timeZone: getConfiguredTimezone(), year: 'numeric', month: 'numeric', day: 'numeric',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
    }).formatToParts(new Date());
    const v = (type) => parts.find(p => p.type === type)?.value || '';
    return `${v('year')}.${v('month')}.${v('day')} ${v('hour')}:${v('minute')}:${v('second')}`;
  }

  return { scheduleTask, rescheduleTasks, stopScheduledTask, startTaskRun, stopAllScheduledTasks };
}

async function fileExists(p) {
  try { await fs.promises.access(p); return true; } catch { return false; }
}
