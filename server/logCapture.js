import fs from 'node:fs';
import path from 'node:path';

/**
 * 捕获 process.stdout/stderr 到日志文件
 * 日志文件按日期轮转，保留最近 N 个文件
 */
export function setupLogCapture({ logDir, maxFiles = 7 }) {
  fs.mkdirSync(logDir, { recursive: true });

  let currentFile = null;
  let currentDate = '';

  function getDateStr() {
    return new Date().toISOString().slice(0, 10); // YYYY-MM-DD
  }

  function getLogPath(dateStr) {
    return path.join(logDir, `strmg-${dateStr}.log`);
  }

  function ensureFile() {
    const today = getDateStr();
    if (today !== currentDate || !currentFile) {
      if (currentFile) currentFile.end();
      currentDate = today;
      currentFile = fs.createWriteStream(getLogPath(today), { flags: 'a' });
      pruneOldFiles();
    }
    return currentFile;
  }

  function pruneOldFiles() {
    try {
      const files = fs.readdirSync(logDir)
        .filter(f => f.startsWith('strmg-') && f.endsWith('.log'))
        .sort();
      while (files.length > maxFiles) {
        fs.unlinkSync(path.join(logDir, files.shift()));
      }
    } catch { /* ignore */ }
  }

  function writeLine(level, msg) {
    const ts = new Date().toISOString().replace('T', ' ').slice(0, 19);
    const line = `[${ts}] [${level}] ${msg}\n`;
    ensureFile().write(line);
  }

  // 拦截 console 输出
  const origLog = console.log;
  const origError = console.error;
  const origWarn = console.warn;

  console.log = (...args) => {
    origLog(...args);
    writeLine('INFO', args.map(String).join(' '));
  };
  console.error = (...args) => {
    origError(...args);
    writeLine('ERROR', args.map(String).join(' '));
  };
  console.warn = (...args) => {
    origWarn(...args);
    writeLine('WARN', args.map(String).join(' '));
  };

  return { getLogPath, logDir };
}
