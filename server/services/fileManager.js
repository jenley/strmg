import fs from 'node:fs';
import path from 'node:path';
import { hashValue } from '../utils/id.js';
import { isSafePathPart } from '../utils/paths.js';

export function createFileManager({ loadTasks, formatError }) {
  async function buildManagedFilesPayload(rootId = '', directory = '') {
    const roots = await loadManagedFileRoots();
    const selectedRoot = resolveRoot(roots, rootId);
    const normalizedDir = normalizeDir(directory);
    const parentDir = normalizedDir ? getParentDir(normalizedDir) : null;
    let entries = [];
    if (selectedRoot?.exists) entries = await listEntries(selectedRoot, normalizedDir);
    return { roots, currentRootId: selectedRoot?.id || null, currentDirectory: normalizedDir, parentDirectory: parentDir, entries };
  }

  async function loadManagedFileRoots() {
    const tasks = loadTasks();
    const grouped = new Map();
    for (const task of tasks) {
      const resolved = path.resolve(task.targetPath);
      if (!grouped.has(resolved)) {
        grouped.set(resolved, { id: hashValue(`root:${resolved}`), targetPath: task.targetPath, resolvedPath: resolved, taskIds: [], taskNames: [], exists: false, error: '' });
      }
      const root = grouped.get(resolved);
      if (!root.taskIds.includes(task.id)) root.taskIds.push(task.id);
      if (!root.taskNames.includes(task.name)) root.taskNames.push(task.name);
    }
    const roots = Array.from(grouped.values()).sort((a, b) => a.targetPath.localeCompare(b.targetPath, 'zh-CN'));
    await Promise.all(roots.map(async (root) => {
      try { const s = await fs.promises.stat(root.resolvedPath); root.exists = s.isDirectory(); } catch (e) { root.exists = false; root.error = e?.code === 'ENOENT' ? '目录不存在。' : formatError(e); }
    }));
    return roots;
  }

  function resolveRoot(roots, rootId) {
    if (!roots.length) return null;
    if (rootId) {
      const found = roots.find(r => r.id === rootId);
      if (!found) { const e = new Error('目录不存在。'); e.status = 404; throw e; }
      return found;
    }
    return roots[0];
  }

  async function listEntries(root, directory) {
    const absDir = resolveAbsPath(root, directory);
    const stat = await fs.promises.stat(absDir);
    if (!stat.isDirectory()) { const e = new Error('不是目录。'); e.status = 400; throw e; }
    const dirents = await fs.promises.readdir(absDir, { withFileTypes: true });
    dirents.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
      return a.name.localeCompare(b.name, 'zh-CN');
    });
    const entries = [];
    for (const d of dirents) {
      if (!isSafePathPart(d.name)) continue;
      const rel = directory ? `${directory}/${d.name}` : d.name;
      const abs = path.join(root.resolvedPath, rel);
      try {
        const s = await fs.promises.stat(abs);
        entries.push({ id: hashValue(`${root.id}:${rel}:${d.isDirectory()?'d':'f'}`), rootId: root.id, relativePath: rel.replace(/\\/g,'/'), name: d.name, type: d.isDirectory() ? 'directory' : 'file', size: d.isDirectory() ? 0 : s.size, updatedAt: s.mtime?.toISOString() });
      } catch {}
    }
    return entries;
  }

  async function deleteEntry(rootId, relativePath) {
    const roots = await loadManagedFileRoots();
    const root = resolveRoot(roots, rootId);
    const norm = normalizeDir(relativePath);
    if (!norm) { const e = new Error('不能删除根目录。'); e.status = 400; throw e; }
    await fs.promises.rm(resolveAbsPath(root, norm), { recursive: true, force: false });
  }

  async function deleteEntries(rootId, relativePaths) {
    if (!relativePaths.length) { const e = new Error('请选择文件。'); e.status = 400; throw e; }
    for (const rp of relativePaths) await deleteEntry(rootId, rp);
    return relativePaths.length;
  }

  async function readStrmContent(rootId, relativePath) {
    const roots = await loadManagedFileRoots();
    const root = resolveRoot(roots, rootId);
    const norm = normalizeDir(relativePath);
    if (!norm || path.extname(norm).toLowerCase() !== '.strm') { const e = new Error('仅支持 .strm 文件。'); e.status = 400; throw e; }
    const abs = resolveAbsPath(root, norm);
    const stat = await fs.promises.stat(abs);
    if (!stat.isFile()) { const e = new Error('不是文件。'); e.status = 400; throw e; }
    if (stat.size > 1024 * 1024) { const e = new Error('文件过大。'); e.status = 413; throw e; }
    return { name: path.basename(norm), relativePath: norm, content: await fs.promises.readFile(abs, 'utf8'), updatedAt: stat.mtime?.toISOString() };
  }

  function normalizeDir(v) {
    const n = String(v || '').replace(/\\/g, '/').split('/').map(s => s.trim()).filter(Boolean);
    if (n.some(p => p === '.' || p === '..')) { const e = new Error('路径不合法。'); e.status = 400; throw e; }
    return n.join('/');
  }

  function getParentDir(dir) {
    const parts = dir.split('/').filter(Boolean);
    return parts.length <= 1 ? '' : parts.slice(0, -1).join('/');
  }

  function resolveAbsPath(root, relPath) {
    const abs = path.resolve(root.resolvedPath, normalizeDir(relPath) || '.');
    const rel = path.relative(root.resolvedPath, abs);
    if (rel === '..' || rel.startsWith('..') || path.isAbsolute(rel)) { const e = new Error('路径越界。'); e.status = 400; throw e; }
    return abs;
  }

  return { buildManagedFilesPayload, deleteEntry, deleteEntries, readStrmContent };
}
