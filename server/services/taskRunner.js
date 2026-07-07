import fs from 'node:fs';
import path from 'node:path';
import cron from 'node-cron';
import { generateId } from '../utils/id.js';
import { isSafePathPart } from '../utils/paths.js';
import { now } from '../utils/time.js';
import { buildExtensionSet, hasExtension } from './extensions.js';

// 并行写入批次大小
const WRITE_BATCH_SIZE = 50;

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
    const mkdirCache = new Set();

    try {
      await fs.promises.mkdir(task.targetPath, { recursive: true });
      mkdirCache.add(task.targetPath);

      const sourceFileNames = new Set();
      const filesToProcess = [];  // 收集待处理文件, 批量并行写入

      const stat = await fs.promises.stat(task.sourcePath);
      if (stat.isFile()) {
        filesToProcess.push({ filePath: task.sourcePath, relativeDir: '' });
      } else {
        await collectFiles({ task, dirPath: task.sourcePath, relativeDir: '',
          extensionSet, subtitleSet, sourceFileNames, filesToProcess });
      }

      progress.addDetail(`扫描完成，发现 ${filesToProcess.length} 个文件`);

      // 批量并行处理
      await processBatch({ task, filesToProcess, progress, extensionSet, subtitleSet, mkdirCache });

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
        details: JSON.stringify(details.slice(0, 500)),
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
        details: JSON.stringify(details.slice(0, 500)),
        processed_count: summary.processedCount, subtitle_count: summary.subtitleCount,
        skipped_count: summary.skippedCount, failure_count: 1,
      });
    }
  }

  // ===== 阶段 1: 收集文件列表 (不执行任何写操作) =====

  async function collectFiles({ task, dirPath, relativeDir, extensionSet, subtitleSet, sourceFileNames, filesToProcess }) {
    let entries;
    try { entries = await fs.promises.readdir(dirPath, { withFileTypes: true }); } catch { return; }

    const subdirs = [];
    for (const entry of entries) {
      if (!isSafePathPart(entry.name)) continue;
      const fullPath = path.join(dirPath, entry.name);
      const relDir = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;

      if (entry.isDirectory()) {
        subdirs.push({ fullPath, relDir });
      } else if (entry.isFile()) {
        const baseName = entry.name.replace(/\.[^.]+$/i, '');
        const isMedia = hasExtension(entry.name, extensionSet);
        const isSubtitle = hasExtension(entry.name, subtitleSet) && task.downloadSubtitles;

        if (isMedia || isSubtitle) {
          sourceFileNames.add(relativeDir ? `${relativeDir}/${baseName}` : baseName);
          filesToProcess.push({
            filePath: fullPath,
            relativeDir,
            fileName: entry.name,
            isMedia,
            isSubtitle,
          });
        }
      }
    }

    // 并行递归所有子目录 (消除串行等待)
    if (subdirs.length) {
      await Promise.all(subdirs.map(({ fullPath, relDir }) =>
        collectFiles({ task, dirPath: fullPath, relativeDir: relDir,
          extensionSet, subtitleSet, sourceFileNames, filesToProcess })
      ));
    }
  }

  // ===== 阶段 2: 批量并行处理 =====

  async function processBatch({ task, filesToProcess, progress, extensionSet, subtitleSet, mkdirCache }) {
    // 预创建所有需要的目录
    const dirsNeeded = new Set();
    for (const f of filesToProcess) {
      dirsNeeded.add(path.join(task.targetPath, f.relativeDir));
    }
    for (const dir of dirsNeeded) {
      if (!mkdirCache.has(dir)) {
        await fs.promises.mkdir(dir, { recursive: true });
        mkdirCache.add(dir);
      }
    }

    // 分批并行处理
    for (let i = 0; i < filesToProcess.length; i += WRITE_BATCH_SIZE) {
      const batch = filesToProcess.slice(i, i + WRITE_BATCH_SIZE);
      const results = await Promise.allSettled(
        batch.map(f => processSingleFile({ task, file: f, progress, subtitleSet }))
      );

      // 统计失败
      for (const r of results) {
        if (r.status === 'rejected') {
          progress.summary.failureCount++;
          progress.addDetail(`处理失败: ${r.reason?.message || '未知错误'}`);
        }
      }
    }
  }

  async function processSingleFile({ task, file, progress, subtitleSet }) {
    const { filePath, relativeDir, fileName, isMedia, isSubtitle } = file;
    const targetDir = path.join(task.targetPath, relativeDir);

    // 字幕文件
    if (isSubtitle) {
      const targetPath = path.join(targetDir, fileName);
      if (!task.overwriteExisting) {
        try {
          await fs.promises.stat(targetPath);
          progress.summary.skippedCount++;
          return;  // 已存在, 跳过
        } catch {}  // ENOENT → 继续复制
      }
      await fs.promises.copyFile(filePath, targetPath);
      progress.summary.subtitleCount++;
      progress.addDetail(`${fileName} 字幕复制`);
      return;
    }

    // 媒体文件 → STRM
    if (!isMedia) return;

    const strmName = fileName.replace(/\.[^.]+$/i, '.strm');
    const strmPath = path.join(targetDir, strmName);

    // 增量检查: STRM 已存在且比源文件新 → 跳过
    // 合并为 1-2 次 fs 调用: 先 stat(strmPath), 仅在需要比较时才 stat(filePath)
    if (!task.overwriteExisting) {
      try {
        const strmStat = await fs.promises.stat(strmPath);
        const srcStat = await fs.promises.stat(filePath);
        if (strmStat.mtimeMs >= srcStat.mtimeMs) {
          progress.summary.skippedCount++;
          return;  // STRM 比源文件新, 跳过
        }
      } catch {
        // stat 失败(ENOENT) → 继续生成
      }
    }

    const strmContent = buildStrmContent({ task, filePath, relativeDir, fileName });
    await fs.promises.writeFile(strmPath, strmContent, 'utf8');
    progress.summary.processedCount++;
    progress.addDetail(`${strmName} 创建成功`);
  }

  function buildStrmContent({ task, filePath, relativeDir, fileName }) {
    switch (task.strmFormat) {
      case 'absolute': return filePath;
      case 'fileuri': return `file://${filePath}`;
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
    let deletedCount = 0;

    // 返回值: 目录清理后是否为空 (避免额外 readdir)
    async function cleanDir(dirPath, relativeDir) {
      let entries;
      try { entries = await fs.promises.readdir(dirPath, { withFileTypes: true }); } catch { return false; }

      const subdirPromises = [];
      let isEmpty = true;

      for (const entry of entries) {
        if (!isSafePathPart(entry.name)) { isEmpty = false; continue; }
        const fullPath = path.join(dirPath, entry.name);
        const relDir = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;

        if (entry.isDirectory()) {
          subdirPromises.push({ fullPath, relDir });
          continue;
        }

        if (!entry.isFile()) { isEmpty = false; continue; }
        const ext = path.extname(entry.name).replace('.', '').toLowerCase();
        if (ext !== 'strm' && !subtitleSet.has(ext)) { isEmpty = false; continue; }

        const baseName = entry.name.replace(/\.[^.]+$/i, '');
        const sourceKey = relativeDir ? `${relativeDir}/${baseName}` : baseName;

        if (!sourceFileNames.has(sourceKey)) {
          try {
            await fs.promises.unlink(fullPath);
            deletedCount++;
            progress.addDetail(`清理孤立 ${relDir}`);
          } catch (err) {
            isEmpty = false;
            progress.addDetail(`清理失败 ${relDir}: ${err.message}`);
          }
        } else {
          isEmpty = false;
        }
      }

      // 并行递归清理子目录
      const subdirResults = await Promise.all(
        subdirPromises.map(({ fullPath, relDir }) => cleanDir(fullPath, relDir))
      );

      // 删除空子目录 (无需额外 readdir)
      for (let i = 0; i < subdirPromises.length; i++) {
        if (subdirResults[i]) {
          try {
            await fs.promises.rmdir(subdirPromises[i].fullPath);
            progress.addDetail(`删除空目录 ${subdirPromises[i].relDir}`);
          } catch {}
        } else {
          isEmpty = false;
        }
      }

      return isEmpty;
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
    let lastDbWrite = 0;
    const DB_WRITE_INTERVAL = 2000;  // DB 写入间隔 2 秒

    const write = (force = false) => {
      const now = Date.now();
      if (!force && now - lastDbWrite < DB_WRITE_INTERVAL) {
        // 还没到写入间隔, 只推 WebSocket
        const appended = pendingDetails;
        pendingDetails = [];
        broadcastRunPatch(runId, {
          processed_count: summary.processedCount,
          subtitle_count: summary.subtitleCount,
          skipped_count: summary.skippedCount,
          failure_count: summary.failureCount,
          details: appended,
        });
        return;
      }

      lastDbWrite = now;
      const appended = pendingDetails;
      pendingDetails = [];
      updateRunRecordAndBroadcast(runId, {
        details: JSON.stringify(details.slice(0, 500)),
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
      changed() { if (!timer) timer = setTimeout(() => { timer = null; write(); }, 1000); },
      flush() { if (timer) { clearTimeout(timer); timer = null; } write(true); },
    };
  }

  // 缓存 Intl.DateTimeFormat 实例 (构造函数开销大，约 0.1-0.5ms)
  let cachedFormatter = null;
  let cachedTimezone = '';

  function formatLogTimestamp() {
    const tz = getConfiguredTimezone();
    if (tz !== cachedTimezone) {
      cachedTimezone = tz;
      cachedFormatter = new Intl.DateTimeFormat('zh-CN', {
        timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
      });
    }
    const parts = cachedFormatter.formatToParts(new Date());
    const v = (type) => parts.find(p => p.type === type)?.value || '';
    return `${v('year')}.${v('month')}.${v('day')} ${v('hour')}:${v('minute')}:${v('second')}`;
  }

  return { scheduleTask, rescheduleTasks, stopScheduledTask, startTaskRun, stopAllScheduledTasks };
}
