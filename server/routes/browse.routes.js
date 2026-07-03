import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { sanitizeText } from '../utils/validators.js';
import { isSafePathPart } from '../utils/paths.js';

// 敏感目录黑名单
const BLOCKED_PREFIXES = ['/etc', '/root', '/proc', '/sys', '/dev', '/boot', '/var/lib', '/usr'];

export function createBrowseRouter(deps) {
  const { requireAuth, getSetting } = deps;
  const router = Router();

  router.get('/', requireAuth(), async (req, res) => {
    try {
      const rawPath = sanitizeText(req.query.path) || '/';
      const resolved = path.resolve(rawPath);

      // 路径安全检查
      if (BLOCKED_PREFIXES.some(bp => resolved === bp || resolved.startsWith(bp + '/'))) {
        return res.status(403).json({ error: '不允许访问该目录' });
      }

      const stat = await fs.promises.stat(resolved);
      if (!stat.isDirectory()) {
        return res.status(400).json({ error: '不是目录' });
      }

      const entries = await fs.promises.readdir(resolved, { withFileTypes: true });
      const directories = [];

      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        if (!isSafePathPart(entry.name)) continue;
        if (entry.name.startsWith('.')) continue;
        directories.push({ name: entry.name, path: path.join(resolved, entry.name) });
      }

      directories.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));

      const parent = path.dirname(resolved);
      res.json({
        path: resolved,
        parent: parent !== resolved ? parent : null,
        directories,
      });
    } catch (e) {
      if (e.code === 'EACCES') return res.status(403).json({ error: '无权限访问' });
      if (e.code === 'ENOENT') return res.status(404).json({ error: '目录不存在' });
      res.status(500).json({ error: e.message });
    }
  });

  return router;
}
