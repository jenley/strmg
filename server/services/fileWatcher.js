import fs from 'node:fs';
import path from 'node:path';
import { isSafePathPart } from '../utils/paths.js';
import { buildExtensionSet, hasExtension } from './extensions.js';

export function createFileWatcher(options) {
  const {
    getTaskById, loadTasks, formatError, getConfiguredTimezone,
    defaultDownloadExtensions, defaultSubtitleExtensions,
    broadcastFileChange,
  } = options;

  // taskId → { watcher, debounceTimer }
  const activeWatchers = new Map();

  function startWatching(task) {
    stopWatching(task.id);

    if (!task.watchEnabled || !task.enabled) return;

    const sourcePath = task.sourcePath;
    let stat;
    try {
      stat = fs.statSync(sourcePath);
    } catch {
      console.warn(`[watch] 源目录不存在: ${sourcePath}`);
      return;
    }

    if (!stat.isDirectory()) return;

    const extensionSet = buildExtensionSet(task.downloadExtensions);
    const subtitleSet = buildExtensionSet(defaultSubtitleExtensions);

    try {
      const watcher = fs.watch(sourcePath, { recursive: true }, (eventType, filename) => {
        if (!filename || !isSafePathPart(path.basename(filename))) return;

        const ext = path.extname(filename).replace('.', '').toLowerCase();
        const isMedia = extensionSet.has(ext);
        const isSubtitle = subtitleSet.has(ext);

        if (!isMedia && !isSubtitle) return;

        // 防抖: 500ms 内的多次变更合并处理
        clearTimeout(activeWatchers.get(task.id)?.debounceTimer);
        const timer = setTimeout(() => {
          handleFileChange(task, eventType, filename, isMedia, isSubtitle);
        }, 500);

        activeWatchers.set(task.id, { watcher, debounceTimer: timer });
      });

      activeWatchers.set(task.id, { watcher, debounceTimer: null });
      console.log(`[watch] 开始监控: ${sourcePath}`);
    } catch (err) {
      console.error(`[watch] 监控失败: ${sourcePath}`, err.message);
    }
  }

  function stopWatching(taskId) {
    const entry = activeWatchers.get(taskId);
    if (entry) {
      clearTimeout(entry.debounceTimer);
      entry.watcher.close();
      activeWatchers.delete(taskId);
    }
  }

  function stopAllWatchers() {
    for (const taskId of activeWatchers.keys()) {
      stopWatching(taskId);
    }
  }

  function rescheduleWatchers() {
    stopAllWatchers();
    loadTasks().forEach(task => {
      if (task.watchEnabled && task.enabled) {
        startWatching(task);
      }
    });
  }

  function getWatchStatus() {
    const status = {};
    for (const [taskId] of activeWatchers) {
      status[taskId] = true;
    }
    return status;
  }

  async function handleFileChange(task, eventType, filename, isMedia, isSubtitle) {
    const sourcePath = task.sourcePath;
    const filePath = path.join(sourcePath, filename);

    // 延时 2 秒后确认文件状态，防止临时操作误触发
    await new Promise(r => setTimeout(r, 2000));

    // 重新检查文件是否存在
    let fileExists = false;
    try {
      await fs.promises.access(filePath);
      fileExists = true;
    } catch {
      fileExists = false;
    }

    const relativePath = filename;
    const dirName = path.dirname(relativePath);
    const baseName = path.basename(filename).replace(/\.[^.]+$/i, '');
    const targetDir = dirName === '.' ? task.targetPath : path.join(task.targetPath, dirName);

    try {
      if (fileExists) {
        // 文件确认存在 → 新增
        if (isMedia) {
          const strmName = baseName + '.strm';
          const strmPath = path.join(targetDir, strmName);

          // 再次确认 .strm 是否已存在 (避免重复创建)
          let strmExists = false;
          try { await fs.promises.access(strmPath); strmExists = true; } catch {}

          if (!strmExists || task.overwriteExisting) {
            await fs.promises.mkdir(targetDir, { recursive: true });
            const strmContent = buildStrmContent(task, filePath, relativePath);
            await fs.promises.writeFile(strmPath, strmContent, 'utf8');
            broadcastFileChange(task.id, { type: 'added', file: filename, message: `新增: ${strmName}` });
            console.log(`[watch] 新增 STRM: ${strmPath}`);
          }
        }

        if (isSubtitle && task.downloadSubtitles) {
          const targetFilePath = path.join(targetDir, path.basename(filename));
          let subExists = false;
          try { await fs.promises.access(targetFilePath); subExists = true; } catch {}

          if (!subExists || task.overwriteExisting) {
            await fs.promises.mkdir(targetDir, { recursive: true });
            await fs.promises.copyFile(filePath, targetFilePath);
            broadcastFileChange(task.id, { type: 'added', file: filename, message: `字幕: ${path.basename(filename)}` });
            console.log(`[watch] 字幕复制: ${targetFilePath}`);
          }
        }
      } else {
        // 文件确认不存在 → 删除
        if (task.deleteOrphaned) {
          if (isMedia) {
            const strmName = baseName + '.strm';
            const strmPath = path.join(targetDir, strmName);
            try {
              await fs.promises.unlink(strmPath);
              broadcastFileChange(task.id, { type: 'deleted', file: filename, message: `删除: ${strmName}` });
              console.log(`[watch] 删除 STRM: ${strmPath}`);
            } catch {}
          }

          if (isSubtitle && task.downloadSubtitles) {
            const targetFilePath = path.join(targetDir, path.basename(filename));
            try {
              await fs.promises.unlink(targetFilePath);
              broadcastFileChange(task.id, { type: 'deleted', file: filename, message: `删除字幕: ${path.basename(filename)}` });
              console.log(`[watch] 删除字幕: ${targetFilePath}`);
            } catch {}
          }

          // 清理空目录
          try {
            const remaining = await fs.promises.readdir(targetDir);
            if (remaining.length === 0) {
              await fs.promises.rmdir(targetDir);
            }
          } catch {}
        }
      }
    } catch (err) {
      console.error(`[watch] 处理失败: ${filename}`, err.message);
      broadcastFileChange(task.id, {
        type: 'error',
        file: filename,
        message: `处理失败: ${err.message}`,
      });
    }
  }

  function buildStrmContent(task, filePath, relativePath) {
    const fileName = path.basename(filePath);
    const dirName = path.dirname(relativePath);
    const relativeDir = dirName === '.' ? '' : dirName;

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
      default:
        return relativeDir ? `${relativeDir}/${fileName}` : fileName;
    }
  }

  return {
    startWatching,
    stopWatching,
    stopAllWatchers,
    rescheduleWatchers,
    getWatchStatus,
  };
}
