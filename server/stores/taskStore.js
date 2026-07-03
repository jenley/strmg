import cron from 'node-cron';
import { now } from '../utils/time.js';
import { clampInteger, normalizeExtensions, sanitizeText } from '../utils/validators.js';
import { normalizeRemotePath } from '../utils/paths.js';

export function normalizeTaskRow(row) {
  return {
    id: String(row.id),
    name: row.name,
    sourcePath: row.source_path,
    targetPath: row.target_path,
    cron: row.cron,
    maxConcurrency: Number(row.max_concurrency),
    downloadExtensions: row.download_extensions,
    downloadSubtitles: Boolean(row.download_subtitles),
    overwriteExisting: Boolean(row.overwrite_existing),
    enabled: Boolean(row.enabled),
    strmFormat: row.strm_format || 'relative',
    customUrlPrefix: row.custom_url_prefix || '',
    deleteOrphaned: Boolean(row.delete_orphaned),
    watchEnabled: Boolean(row.watch_enabled),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastRunAt: row.last_run_at,
  };
}

export function createTaskStore({ db, scheduleTask, stopScheduledTask }) {
  function loadTasks() {
    return db.prepare('SELECT * FROM tasks ORDER BY created_at DESC').all().map(normalizeTaskRow);
  }

  function getTaskById(id) {
    const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
    return row ? normalizeTaskRow(row) : null;
  }

  function createTaskRecord(task) {
    const ts = now();
    const result = db.prepare(`
      INSERT INTO tasks (name, source_path, target_path, cron, max_concurrency,
        download_extensions, download_subtitles, overwrite_existing, enabled,
        strm_format, custom_url_prefix, delete_orphaned, watch_enabled, created_at, updated_at, last_run_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      task.name, task.sourcePath, task.targetPath, task.cron,
      task.maxConcurrency, task.downloadExtensions, task.downloadSubtitles ? 1 : 0,
      task.overwriteExisting ? 1 : 0, task.enabled ? 1 : 0,
      task.strmFormat, task.customUrlPrefix, task.deleteOrphaned ? 1 : 0, task.watchEnabled ? 1 : 0, ts, ts, null,
    );
    return String(result.lastInsertRowid);
  }

  function updateTaskRecord(id, task) {
    db.prepare(`
      UPDATE tasks SET name=?, source_path=?, target_path=?, cron=?, max_concurrency=?,
        download_extensions=?, download_subtitles=?, overwrite_existing=?, enabled=?,
        strm_format=?, custom_url_prefix=?, delete_orphaned=?, watch_enabled=?, updated_at=?
      WHERE id=?
    `).run(
      task.name, task.sourcePath, task.targetPath, task.cron,
      task.maxConcurrency, task.downloadExtensions, task.downloadSubtitles ? 1 : 0,
      task.overwriteExisting ? 1 : 0, task.enabled ? 1 : 0,
      task.strmFormat, task.customUrlPrefix, task.deleteOrphaned ? 1 : 0, task.watchEnabled ? 1 : 0, now(), id,
    );
  }

  function removeTaskRecord(id) {
    db.prepare('DELETE FROM tasks WHERE id = ?').run(id);
  }

  function updateTaskLastRunAt(id, value) {
    db.prepare('UPDATE tasks SET last_run_at = ?, updated_at = ? WHERE id = ?').run(value, now(), id);
  }

  function findDuplicateTask(sourcePath, targetPath, excludeId = null) {
    if (!sourcePath || !targetPath) return null;
    const row = excludeId
      ? db.prepare('SELECT id FROM tasks WHERE source_path=? AND target_path=? AND id!=?').get(sourcePath, targetPath, excludeId)
      : db.prepare('SELECT id FROM tasks WHERE source_path=? AND target_path=?').get(sourcePath, targetPath);
    return row ? String(row.id) : null;
  }

  function normalizeTaskPayload(input, existing = null) {
    const name = sanitizeText(input?.name ?? existing?.name ?? '');
    const sourcePath = normalizeRemotePath(input?.sourcePath ?? existing?.sourcePath ?? '/');
    const targetPath = sanitizeText(input?.targetPath ?? existing?.targetPath ?? '');
    const cronExpr = sanitizeText(input?.cron ?? existing?.cron ?? '');
    const maxConcurrency = clampInteger(input?.maxConcurrency ?? existing?.maxConcurrency ?? 5, 1, 50);
    const downloadExtensions = normalizeExtensions(input?.downloadExtensions ?? existing?.downloadExtensions ?? 'mp4,mkv');
    const downloadSubtitles = Boolean(input?.downloadSubtitles ?? existing?.downloadSubtitles ?? false);
    const overwriteExisting = Boolean(input?.overwriteExisting ?? existing?.overwriteExisting ?? false);
    const enabled = input?.enabled !== undefined ? Boolean(input.enabled) : (existing?.enabled ?? true);
    const strmFormat = sanitizeText(input?.strmFormat ?? existing?.strmFormat ?? 'relative');
    const customUrlPrefix = sanitizeText(input?.customUrlPrefix ?? existing?.customUrlPrefix ?? '');
    const deleteOrphaned = Boolean(input?.deleteOrphaned ?? existing?.deleteOrphaned ?? false);
    const watchEnabled = Boolean(input?.watchEnabled ?? existing?.watchEnabled ?? false);
    const errors = [];

    if (!name) errors.push('任务名称不能为空。');
    if (!targetPath) errors.push('目标输出目录不能为空。');
    if (!downloadExtensions) errors.push('下载后缀不能为空。');
    if (cronExpr && !cron.validate(cronExpr)) errors.push('Cron 表达式无效。');
    if (!['relative', 'absolute', 'fileuri', 'custom'].includes(strmFormat)) {
      errors.push('STRM 格式无效。');
    }
    if (strmFormat === 'custom' && !customUrlPrefix) {
      errors.push('自定义格式需要填写 URL 前缀。');
    }
    if (sourcePath && targetPath) {
      const dup = findDuplicateTask(sourcePath, targetPath, existing?.id || null);
      if (dup) errors.push('相同源目录和输出目录的任务已存在。');
    }

    return { errors, task: { name, sourcePath, targetPath, cron: cronExpr, maxConcurrency, downloadExtensions, downloadSubtitles, overwriteExisting, enabled, strmFormat, customUrlPrefix, deleteOrphaned, watchEnabled } };
  }

  return { loadTasks, getTaskById, createTaskRecord, updateTaskRecord, removeTaskRecord, updateTaskLastRunAt, normalizeTaskPayload };
}
