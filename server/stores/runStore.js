import { now } from '../utils/time.js';
import { safeParseJsonArray, sanitizeText } from '../utils/validators.js';

export function createRunStore({ db, getMaxRunHistory, getLogCleanupEnabled, getLogRetentionDays }) {
  const insertRunLog = db.prepare('INSERT INTO run_logs (run_id, line_index, message, created_at) VALUES (?, ?, ?, ?)');
  let runCountSincePrune = 0;

  // 内存缓存: run_id → 下一个可用的 line_index，避免每次 appendRunLog 都查 MAX
  const nextLineIndexCache = new Map();

  // 允许更新的列白名单
  const ALLOWED_COLUMNS = new Set([
    'completed_at', 'status', 'message', 'details',
    'processed_count', 'subtitle_count', 'skipped_count', 'failure_count',
  ]);

  function createRunRecord(run) {
    const initialDetails = run.details || [];
    const tx = db.transaction(() => {
      db.prepare(`
        INSERT INTO runs (id, task_id, task_name, trigger_type, started_at, completed_at, status, message, details,
          processed_count, subtitle_count, skipped_count, failure_count)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(run.id, run.taskId, run.taskName, run.triggerType, run.startedAt, run.completedAt,
        run.status, run.message, JSON.stringify(initialDetails),
        run.processedCount || 0, run.subtitleCount || 0, run.skippedCount || 0, run.failureCount || 0);
      initialDetails.forEach((msg, i) => insertRunLog.run(run.id, i, String(msg || ''), now()));
    });
    tx();
    // 初始化缓存: 下一个可用行索引 = 初始日志数
    nextLineIndexCache.set(run.id, initialDetails.length);
    runCountSincePrune++;
    if (runCountSincePrune >= 10) { pruneRuns(); runCountSincePrune = 0; }
  }

  function updateRunRecord(runId, values) {
    const normalized = { ...values };
    if (Array.isArray(values.details)) {
      // 使用内存缓存获取已写入的日志数，避免每次 SELECT COUNT(*)
      const existingCount = nextLineIndexCache.get(runId)
        ?? Number(db.prepare('SELECT COUNT(*) AS c FROM run_logs WHERE run_id=?').get(runId)?.c || 0);
      const newMsgs = values.details.slice(existingCount);
      if (newMsgs.length) {
        const tx = db.transaction(() => {
          newMsgs.forEach((msg, i) => insertRunLog.run(runId, existingCount + i, String(msg || ''), now()));
        });
        tx();
        nextLineIndexCache.set(runId, existingCount + newMsgs.length);
      }
      normalized.details = JSON.stringify(values.details.slice(-300));
    }
    const keys = Object.keys(normalized).filter(k => ALLOWED_COLUMNS.has(k));
    if (!keys.length) return;
    db.prepare(`UPDATE runs SET ${keys.map(k => `${k}=?`).join(', ')} WHERE id=?`).run(
      ...keys.map(k => normalized[k]), runId);
  }

  function appendRunLog(runId, message) {
    // O(1): 从内存缓存获取下一个行索引，不再查询数据库
    let nextIdx = nextLineIndexCache.get(runId);
    if (nextIdx === undefined) {
      // 仅首次（缓存未命中）才查库
      nextIdx = Number(db.prepare('SELECT COALESCE(MAX(line_index),-1)+1 AS n FROM run_logs WHERE run_id=?').get(runId)?.n || 0);
    }
    insertRunLog.run(runId, nextIdx, String(message || ''), now());
    nextLineIndexCache.set(runId, nextIdx + 1);
  }

  // 轻量映射: 不加载日志，仅用于删除前的状态检查
  function mapRunRowLite(row) {
    return {
      id: row.id, taskId: row.task_id, taskName: row.task_name,
      triggerType: row.trigger_type, startedAt: row.started_at, completedAt: row.completed_at,
      status: row.status, message: row.message,
      details: safeParseJsonArray(row.details),
      processedCount: Number(row.processed_count), subtitleCount: Number(row.subtitle_count),
      skippedCount: Number(row.skipped_count), failureCount: Number(row.failure_count),
    };
  }

  function mapRunRow(row, logsMap = null) {
    const logs = logsMap ? (logsMap.get(row.id) || []) : loadRunLogs(row.id);
    return {
      id: row.id, taskId: row.task_id, taskName: row.task_name,
      triggerType: row.trigger_type, startedAt: row.started_at, completedAt: row.completed_at,
      status: row.status, message: row.message,
      details: logs.length ? logs : safeParseJsonArray(row.details),
      processedCount: Number(row.processed_count), subtitleCount: Number(row.subtitle_count),
      skippedCount: Number(row.skipped_count), failureCount: Number(row.failure_count),
    };
  }

  // 批量加载日志 (消除 N+1 查询)
  function batchLoadRunLogsMap(rows) {
    if (!rows.length) return new Map();
    const placeholders = rows.map(() => '?').join(',');
    const ids = rows.map(r => r.id);
    const logRows = db.prepare(`
      SELECT run_id, message FROM run_logs
      WHERE run_id IN (${placeholders})
      ORDER BY run_id, line_index ASC
    `).all(...ids);
    const map = new Map();
    for (const lr of logRows) {
      if (!map.has(lr.run_id)) map.set(lr.run_id, []);
      map.get(lr.run_id).push(lr.message);
    }
    return map;
  }

  function loadRunLogs(runId) {
    return db.prepare('SELECT message FROM run_logs WHERE run_id=? ORDER BY line_index ASC').all(runId).map(r => r.message);
  }

  // ===== 分页查询 =====

  function loadRunsPaginated({ limit = 20, offset = 0, taskId = null, status = null } = {}) {
    let where = '1=1';
    const params = [];
    if (taskId) { where += ' AND task_id = ?'; params.push(taskId); }
    if (status) { where += ' AND status = ?'; params.push(status); }

    const total = Number(db.prepare(`SELECT COUNT(*) AS c FROM runs WHERE ${where}`).get(...params)?.c || 0);
    const rows = db.prepare(`SELECT * FROM runs WHERE ${where} ORDER BY started_at DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
    const logsMap = batchLoadRunLogsMap(rows);
    const items = rows.map(r => mapRunRow(r, logsMap));

    return { items, total, limit, offset, hasMore: offset + limit < total };
  }

  // 保留旧接口用于兼容 (内部任务等)
  function loadRuns() {
    const rows = db.prepare('SELECT * FROM runs ORDER BY started_at DESC').all();
    const logsMap = batchLoadRunLogsMap(rows);
    return rows.map(r => mapRunRow(r, logsMap));
  }

  function loadRunsByTask(taskId) {
    const rows = db.prepare('SELECT * FROM runs WHERE task_id=? ORDER BY started_at DESC').all(taskId);
    const logsMap = batchLoadRunLogsMap(rows);
    return rows.map(r => mapRunRow(r, logsMap));
  }

  function getRunById(id) {
    const row = db.prepare('SELECT * FROM runs WHERE id=?').get(id);
    return row ? mapRunRow(row) : null;
  }

  function deleteRunRecords(ids) {
    // 批量查询代替逐个 getRunById (消除 N+1)
    if (!ids.length) return 0;
    const queryPh = ids.map(() => '?').join(',');
    const rows = db.prepare(`SELECT * FROM runs WHERE id IN (${queryPh})`).all(...ids);
    const runs = rows.map(mapRunRowLite);
    if (runs.some(r => r.status === 'running')) {
      const e = new Error('运行中的记录不能删除。'); e.status = 409; throw e;
    }
    const targetIds = runs.map(r => r.id);
    if (!targetIds.length) return 0;
    const delPh = targetIds.map(() => '?').join(',');
    const result = db.transaction(() => {
      db.prepare(`DELETE FROM run_logs WHERE run_id IN (${delPh})`).run(...targetIds);
      return db.prepare(`DELETE FROM runs WHERE id IN (${delPh})`).run(...targetIds);
    })();
    for (const id of targetIds) nextLineIndexCache.delete(id);
    return Number(result.changes || 0);
  }

  function clearAllRuns() {
    const result = db.transaction(() => {
      db.prepare("DELETE FROM run_logs WHERE run_id IN (SELECT id FROM runs WHERE status != 'running')").run();
      return db.prepare("DELETE FROM runs WHERE status != 'running'").run();
    })();
    // 清理内存缓存，防止泄漏
    for (const [id] of nextLineIndexCache) {
      // 保留仍在运行的 run 的缓存
      const row = db.prepare('SELECT 1 FROM runs WHERE id=?').get(id);
      if (!row) nextLineIndexCache.delete(id);
    }
    return Number(result.changes || 0);
  }

  function pruneRuns() {
    // 用范围删除替代 NOT IN 子查询: 找到第 N 条的 started_at，删除更早的记录
    const maxHistory = getMaxRunHistory();
    const cutoff = db.prepare('SELECT started_at FROM runs ORDER BY started_at DESC LIMIT 1 OFFSET ?').get(maxHistory - 1);
    if (!cutoff) return;
    const oldIds = db.prepare('SELECT id FROM runs WHERE started_at < ?').all(cutoff.started_at).map(r => r.id);
    if (!oldIds.length) return;
    const placeholders = oldIds.map(() => '?').join(',');
    db.transaction(() => {
      db.prepare(`DELETE FROM run_logs WHERE run_id IN (${placeholders})`).run(...oldIds);
      db.prepare(`DELETE FROM runs WHERE id IN (${placeholders})`).run(...oldIds);
    })();
    // 清理内存缓存
    for (const id of oldIds) nextLineIndexCache.delete(id);
  }

  function cleanupExpiredRuns() {
    if (!getLogCleanupEnabled()) return 0;
    const cutoff = new Date(Date.now() - getLogRetentionDays() * 86400000).toISOString();
    return db.transaction(() => {
      db.prepare(`DELETE FROM run_logs WHERE run_id IN (SELECT id FROM runs WHERE status!='running' AND COALESCE(completed_at,started_at)<?)`).run(cutoff);
      return db.prepare(`DELETE FROM runs WHERE status!='running' AND COALESCE(completed_at,started_at)<?`).run(cutoff);
    })();
  }

  return { createRunRecord, updateRunRecord, appendRunLog, loadRuns, loadRunsPaginated, loadRunsByTask, getRunById, deleteRunRecords, clearAllRuns, cleanupExpiredRuns };
}
