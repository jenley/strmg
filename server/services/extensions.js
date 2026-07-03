import path from 'node:path';

export function buildExtensionSet(value) {
  return new Set(
    String(value || '').split(',').map(e => e.trim().toLowerCase().replace(/^\./, '')).filter(Boolean)
  );
}

export function hasExtension(fileName, extensionSet) {
  const ext = path.extname(fileName || '').replace('.', '').toLowerCase();
  return extensionSet.has(ext);
}
