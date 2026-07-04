export function sanitizeText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

export function parseBoolean(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') {
    const n = value.trim().toLowerCase();
    if (['false', '0', 'no', 'off'].includes(n)) return false;
    if (['true', '1', 'yes', 'on'].includes(n)) return true;
  }
  return Boolean(value);
}

export function clampInteger(value, min, max, defaultVal) {
  const parsed = Number.parseInt(String(value), 10);
  if (Number.isNaN(parsed)) return defaultVal !== undefined ? defaultVal : min;
  return Math.max(min, Math.min(max, parsed));
}

export function normalizeExtensions(value) {
  return String(value || '')
    .split(',')
    .map(e => e.trim().toLowerCase().replace(/^\./, ''))
    .filter(Boolean)
    .join(',');
}

export function isValidTimezone(value) {
  try {
    new Intl.DateTimeFormat('zh-CN', { timeZone: value }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

export function normalizeTimezone(value) {
  return sanitizeText(value).replace(/\s+/g, '');
}

export function safeParseJsonArray(value) {
  try { const p = JSON.parse(value || '[]'); return Array.isArray(p) ? p : []; } catch { return []; }
}
