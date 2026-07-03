import { Router } from 'express';
import { sanitizeText } from '../utils/validators.js';

export function createFilesRouter(deps) {
  const { requireAuth, buildManagedFilesPayload, readStrmContent, deleteEntry, deleteEntries } = deps;
  const router = Router();

  router.get('/', requireAuth(), (req, res) => {
    try {
      const payload = buildManagedFilesPayload(sanitizeText(req.query.rootId), sanitizeText(req.query.directory));
      res.json(payload);
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });

  router.get('/content', requireAuth(), (req, res) => {
    try {
      const content = readStrmContent(sanitizeText(req.query.rootId), sanitizeText(req.query.relativePath));
      res.json(content);
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });

  router.delete('/', requireAuth(), (req, res) => {
    try { deleteEntry(sanitizeText(req.body?.rootId), sanitizeText(req.body?.relativePath)); res.status(204).end(); }
    catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });

  router.post('/bulk-delete', requireAuth(), (req, res) => {
    try { const count = deleteEntries(sanitizeText(req.body?.rootId), req.body?.relativePaths || []); res.json({ deletedCount: count }); }
    catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });

  return router;
}
