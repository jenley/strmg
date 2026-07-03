import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { sanitizeText } from '../utils/validators.js';
import { isSafePathPart } from '../utils/paths.js';
import { buildExtensionSet, hasExtension } from '../services/extensions.js';

export function createPreviewRouter(deps) {
  const { requireAuth, defaultDownloadExtensions, defaultSubtitleExtensions } = deps;
  const router = Router();

  router.post('/', requireAuth(), async (req, res) => {
    try {
      const sourcePath = path.resolve(sanitizeText(req.body?.sourcePath) || '/');
      const extensions = sanitizeText(req.body?.extensions) || defaultDownloadExtensions;
      const strmFormat = sanitizeText(req.body?.strmFormat) || 'relative';
      const customUrlPrefix = sanitizeText(req.body?.customUrlPrefix) || '';

      const stat = await fs.promises.stat(sourcePath);
      if (!stat.isDirectory()) {
        return res.status(400).json({ error: '源路径不是目录' });
      }

      const extensionSet = buildExtensionSet(extensions);
      const subtitleSet = buildExtensionSet(defaultSubtitleExtensions);
      const MAX_FILES = 50;

      const files = [];
      const subtitles = [];

      await scanDir(sourcePath, '', { extensionSet, subtitleSet, files, subtitles, maxFiles: MAX_FILES });

      // 为每个文件生成 STRM 内容预览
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

async function scanDir(dirPath, relativeDir, ctx) {
  if (ctx.files.length >= ctx.maxFiles) return;

  let entries;
  try {
    entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
  } catch {
    return;  // 跳过无权限目录
  }

  for (const entry of entries) {
    if (ctx.files.length >= ctx.maxFiles) break;
    if (!isSafePathPart(entry.name)) continue;
    if (entry.name.startsWith('.')) continue;

    const fullPath = path.join(dirPath, entry.name);
    const relDir = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;

    if (entry.isDirectory()) {
      await scanDir(fullPath, relDir, ctx);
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
