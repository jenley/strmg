import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { sanitizeText } from '../utils/validators.js';
import { isSafePathPart } from '../utils/paths.js';
import { buildExtensionSet, hasExtension } from '../services/extensions.js';

const BLOCKED_PREFIXES = ['/etc', '/root', '/proc', '/sys', '/dev', '/boot', '/var/lib', '/usr'];
const MAX_DEPTH = 10;

export function createPreviewRouter(deps) {
  const { requireAuth, defaultDownloadExtensions, defaultSubtitleExtensions } = deps;
  const router = Router();

  router.post('/', requireAuth(), async (req, res) => {
    try {
      const sourcePath = path.resolve(sanitizeText(req.body?.sourcePath) || '/');
      const extensions = sanitizeText(req.body?.extensions) || defaultDownloadExtensions;
      const strmFormat = sanitizeText(req.body?.strmFormat) || 'relative';
      const customUrlPrefix = sanitizeText(req.body?.customUrlPrefix) || '';

      // 路径安全检查
      if (BLOCKED_PREFIXES.some(bp => sourcePath === bp || sourcePath.startsWith(bp + '/'))) {
        return res.status(403).json({ error: '不允许访问该目录' });
      }

      const stat = await fs.promises.stat(sourcePath);
      if (!stat.isDirectory()) {
        return res.status(400).json({ error: '源路径不是目录' });
      }

      const extensionSet = buildExtensionSet(extensions);
      const subtitleSet = buildExtensionSet(defaultSubtitleExtensions);
      const MAX_FILES = 50;

      const files = [];
      const subtitles = [];

      await scanDir(sourcePath, '', { extensionSet, subtitleSet, files, subtitles, maxFiles: MAX_FILES, maxDepth: MAX_DEPTH });

      const filePreviews = files.slice(0, 20).map(f => ({
        name: f.name,
        strmContent: buildStrmContent(f.fullPath, f.relativePath, f.name, strmFormat, customUrlPrefix),
      }));

      res.json({
        sourcePath,
        fileCount: files.length,
        subtitleCount: subtitles.length,
        truncated: files.length > MAX_FILES,
        files: filePreviews,
        subtitles: subtitles.slice(0, 10).map(s => ({ name: s.name })),
      });
    } catch (e) {
      if (e.code === 'ENOENT') return res.status(404).json({ error: '目录不存在' });
      res.status(500).json({ error: e.message });
    }
  });

  return router;
}

async function scanDir(dirPath, relativeDir, ctx, depth = 0) {
  if (depth > ctx.maxDepth) return;
  if (ctx.files.length >= ctx.maxFiles) return;

  let entries;
  try {
    entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (ctx.files.length >= ctx.maxFiles) break;
    if (!isSafePathPart(entry.name)) continue;
    if (entry.name.startsWith('.')) continue;

    const fullPath = path.join(dirPath, entry.name);
    const relDir = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;

    if (entry.isDirectory()) {
      // 检查是否为符号链接 (防止循环)
      try {
        const st = await fs.promises.lstat(fullPath);
        if (st.isSymbolicLink()) continue;
      } catch {
        continue;
      }
      await scanDir(fullPath, relDir, ctx, depth + 1);
    } else if (entry.isFile()) {
      if (hasExtension(entry.name, ctx.subtitleSet)) {
        ctx.subtitles.push({ name: entry.name, fullPath, relativePath: relDir });
      } else if (hasExtension(entry.name, ctx.extensionSet)) {
        ctx.files.push({ name: entry.name, fullPath, relativePath: relDir });
      }
    }
  }
}

function buildStrmContent(fullPath, relativePath, fileName, strmFormat, customUrlPrefix) {
  switch (strmFormat) {
    case 'absolute':
      return fullPath;
    case 'fileuri':
      return `file://${fullPath}`;
    case 'custom': {
      const prefix = customUrlPrefix.replace(/\/+$/, '');
      return `${prefix}/${relativePath}`;
    }
    case 'relative':
    default:
      return relativePath;
  }
}
