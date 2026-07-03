import { Router } from 'express';

export function createBackupRouter(deps) {
  const { requireAuth, upload, buildBackupPayload, restoreBackupPayload, formatError } = deps;
  const router = Router();

  router.get('/export', requireAuth(), (_req, res) => {
    try { res.json(buildBackupPayload()); } catch (e) { res.status(500).json({ error: formatError(e) }); }
  });

  router.post('/import', requireAuth(), upload.single('file'), async (req, res) => {
    try {
      if (!req.file) return res.status(400).json({ error: '请上传备份文件。' });
      const payload = JSON.parse(req.file.buffer.toString('utf8'));
      const result = await restoreBackupPayload(payload);
      res.json(result);
    } catch (e) { res.status(500).json({ error: formatError(e) }); }
  });

  return router;
}
