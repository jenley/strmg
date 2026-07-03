import { clampInteger, isValidTimezone, normalizeTimezone, parseBoolean, sanitizeText } from './utils/validators.js';

export function createAppConfigManager(options) {
  const {
    getSetting, setSetting, envPort, defaultLogCleanupEnabled,
    defaultLogRetentionDays, defaultMaxRunHistory, defaultTimezone, getRuntimePort, onApply,
  } = options;

  function ensureAppSettings() {
    if (!getSetting('app_port')) setSetting('app_port', String(envPort));
    if (!getSetting('log_cleanup_enabled')) setSetting('log_cleanup_enabled', defaultLogCleanupEnabled ? '1' : '0');
    if (!getSetting('log_retention_days')) setSetting('log_retention_days', String(defaultLogRetentionDays));
    if (!getSetting('max_run_history')) setSetting('max_run_history', String(defaultMaxRunHistory));
    if (!getSetting('timezone')) setSetting('timezone', normalizeTimezone(process.env.TZ) || defaultTimezone);
  }

  function getConfiguredPort() { return clampInteger(getSetting('app_port') || envPort, 1, 65535); }
  function getLogCleanupEnabled() { return parseBoolean(getSetting('log_cleanup_enabled') ?? '1'); }
  function getLogRetentionDays() { return clampInteger(getSetting('log_retention_days') || defaultLogRetentionDays, 1, 3650); }
  function getMaxRunHistory() { return clampInteger(getSetting('max_run_history') || defaultMaxRunHistory, 10, 100000); }
  function getConfiguredTimezone() { return normalizeTimezone(getSetting('timezone') || process.env.TZ) || defaultTimezone; }

  function getAppConfigPayload() {
    return {
      port: getConfiguredPort(),
      runtimePort: getRuntimePort() || envPort,
      logCleanupEnabled: getLogCleanupEnabled(),
      logRetentionDays: getLogRetentionDays(),
      maxRunHistory: getMaxRunHistory(),
      timezone: getConfiguredTimezone(),
    };
  }

  function normalizeAppConfigPayload(input, fallback = getAppConfigPayload()) {
    const port = Number.parseInt(String(input?.port ?? fallback.port), 10);
    const logRetentionDays = Number.parseInt(String(input?.logRetentionDays ?? fallback.logRetentionDays), 10);
    const maxRunHistory = Number.parseInt(String(input?.maxRunHistory ?? fallback.maxRunHistory), 10);
    const logCleanupEnabled = parseBoolean(input?.logCleanupEnabled ?? fallback.logCleanupEnabled);
    const timezone = normalizeTimezone(input?.timezone ?? fallback.timezone);
    const errors = [];
    if (!Number.isInteger(port) || port < 1 || port > 65535) errors.push('PORT 必须是 1-65535 的整数。');
    if (!Number.isInteger(logRetentionDays) || logRetentionDays < 1 || logRetentionDays > 3650) errors.push('日志保留天数必须是 1-3650。');
    if (!Number.isInteger(maxRunHistory) || maxRunHistory < 10 || maxRunHistory > 100000) errors.push('最大记录数必须是 10-100000。');
    if (!timezone || !isValidTimezone(timezone)) errors.push('时区无效。');
    return { errors, config: { port, logCleanupEnabled, logRetentionDays, maxRunHistory, timezone } };
  }

  function applyAppConfig(config) {
    setSetting('app_port', String(clampInteger(config.port, 1, 65535)));
    setSetting('log_cleanup_enabled', config.logCleanupEnabled ? '1' : '0');
    setSetting('log_retention_days', String(clampInteger(config.logRetentionDays, 1, 3650)));
    setSetting('max_run_history', String(clampInteger(config.maxRunHistory, 10, 100000)));
    setSetting('timezone', normalizeTimezone(config.timezone));
    process.env.TZ = getConfiguredTimezone();
    onApply?.();
  }

  return { ensureAppSettings, getConfiguredPort, getLogCleanupEnabled, getLogRetentionDays, getMaxRunHistory, getConfiguredTimezone, getAppConfigPayload, normalizeAppConfigPayload, applyAppConfig };
}
