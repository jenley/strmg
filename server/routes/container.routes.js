import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';

export function createContainerRouter(deps) {
  const { requireAuth, logDir } = deps;
  const router = Router();

  // 获取可用的日志文件日期列表
  router.get('/logs/dates', requireAuth(), (_req, res) => {
    try {
      if (!fs.existsSync(logDir)) return res.json([]);
      const files = fs.readdirSync(logDir)
        .filter(f => f.startsWith('strmg-') && f.endsWith('.log'))
        .map(f => f.replace('strmg-', '').replace('.log', ''))
        .sort()
        .reverse();
      res.json(files);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // 读取指定日期的日志内容
  router.get('/logs', requireAuth(), (req, res) => {
    try {
      const date = req.query.date || new Date().toISOString().slice(0, 10);
      const lines = Math.min(Math.max(parseInt(req.query.lines) || 500, 1), 5000);
      const level = (req.query.level || '').toLowerCase();

      const logPath = path.join(logDir, `strmg-${date}.log`);
      if (!fs.existsSync(logPath)) return res.json({ date, total: 0, lines: [] });

      const content = fs.readFileSync(logPath, 'utf8');
      let allLines = content.split('\n').filter(l => l.trim());

      if (level) {
        allLines = allLines.filter(l => l.toLowerCase().includes(`[${level}]`));
      }

      const total = allLines.length;
      const tail = allLines.slice(-lines);
      res.json({ date, total, lines: tail });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  return router;
}
