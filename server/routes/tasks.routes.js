import { Router } from 'express';

export function createTasksRouter(deps) {
  const { requireAuth, loadTasks, getTaskById, normalizeTaskPayload, createTaskRecord, updateTaskRecord, removeTaskRecord, scheduleTask, stopScheduledTask, startTaskRun, loadRunsByTask, startWatching, stopWatching, onTaskChange } = deps;
  const router = Router();

  router.get('/', requireAuth(), (_req, res) => {
    try { res.json(loadTasks()); } catch (e) { res.status(500).json({ error: e.message }); }
  });

  router.post('/', requireAuth(), (req, res) => {
    try {
      const { errors, task } = normalizeTaskPayload(req.body);
      if (errors.length) return res.status(400).json({ errors });
      const id = createTaskRecord(task);
      const created = getTaskById(id);
      scheduleTask(created);
      if (created.watchEnabled && created.enabled) startWatching(created);
      onTaskChange?.();
      res.status(201).json(created);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  router.put('/:id', requireAuth(), (req, res) => {
    try {
      const existing = getTaskById(req.params.id);
      if (!existing) return res.status(404).json({ error: '任务不存在。' });
      const { errors, task } = normalizeTaskPayload(req.body, existing);
      if (errors.length) return res.status(400).json({ errors });
      stopScheduledTask(existing.id);
      stopWatching(existing.id);
      updateTaskRecord(req.params.id, task);
      const updated = getTaskById(req.params.id);
      scheduleTask(updated);
      if (updated.watchEnabled && updated.enabled) startWatching(updated);
      onTaskChange?.();
      res.json(updated);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  router.delete('/:id', requireAuth(), (req, res) => {
    try {
      const existing = getTaskById(req.params.id);
      if (!existing) return res.status(404).json({ error: '任务不存在。' });
      stopScheduledTask(existing.id);
      stopWatching(existing.id);
      removeTaskRecord(req.params.id);
      onTaskChange?.();
      res.status(204).end();
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  router.post('/:id/trigger', requireAuth(), async (req, res) => {
    try {
      const run = await startTaskRun(req.params.id, 'manual');
      res.status(201).json(run);
    } catch (e) { res.status(e.status || 500).json({ code: e.code, error: e.message }); }
  });

  router.get('/:id/runs', requireAuth(), (req, res) => {
    try { res.json(loadRunsByTask(req.params.id)); } catch (e) { res.status(500).json({ error: e.message }); }
  });

  return router;
}
