import { Router } from 'express';
import { sanitizeText, clampInteger } from '../utils/validators.js';

export function createRunsRouter(deps) {
  const { requireAuth, loadRuns, loadRunsPaginated, getRunById, deleteRunRecords, clearAllRuns } = deps;
  const router = Router();

  // 分页查询
  router.get('/', requireAuth(), (req, res) => {
    try {
      const limit = clampInteger(req.query.limit, 1, 100, 20);
      const offset = clampInteger(req.query.offset, 0, 1000000, 0);
      const taskId = sanitizeText(req.query.taskId) || null;
      const status = sanitizeText(req.query.status) || null;
      res.json(loadRunsPaginated({ limit, offset, taskId, status }));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  router.get('/:id', requireAuth(), (req, res) => {
    try {
      const run = getRunById(req.params.id);
      if (!run) return res.status(404).json({ error: '记录不存在。' });
      res.json(run);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  router.delete('/:id', requireAuth(), (req, res) => {
    try { deleteRunRecords([req.params.id]); res.status(204).end(); }
    catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });

  router.post('/bulk-delete', requireAuth(), (req, res) => {
    try { const count = deleteRunRecords(req.body?.ids || []); res.json({ deletedCount: count }); }
    catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });

  router.post('/clear', requireAuth(), (_req, res) => {
    try { const count = clearAllRuns(); res.json({ deletedCount: count }); }
    catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });

  return router;
}
