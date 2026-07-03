# strmg — 本地 STRM 文件生成器 实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 构建一个本地 STRM 文件生成管理后台，扫描本地目录中的媒体文件，生成 .strm 文件供 Jellyfin/Emby 使用，支持定时任务、进度推送、文件管理和备份恢复。

**Architecture:** Express 5 + SQLite (better-sqlite3) 后端，纯 HTML/CSS/JS 前端（无构建步骤）。任务执行器扫描本地文件系统（非 OpenList API），通过 WebSocket 推送实时进度。前端通过 hash 路由切换页面，所有 API 通过 Bearer Token 认证。

**Tech Stack:** Node.js >=20.19, Express 5, better-sqlite3, node-cron, WebSocket (原生实现)

## Global Constraints

- Node.js >=20.19, npm 10+
- 数据库: SQLite (better-sqlite3), WAL 模式
- 认证: 单管理员, SHA-256 哈希密码, Session Token
- 前端: 纯静态 HTML/CSS/JS, 无构建步骤, 中文 UI
- STRM 内容格式: 可配置（相对路径/绝对路径/file:// URI/自定义前缀+相对路径）
- 项目路径: `/vol1/1000/appdata/strmg`

---

## File Structure

```
strmg/
├── package.json
├── server.js                      # 入口
├── server/
│   ├── bootstrap.js               # 依赖组装
│   ├── auth.js                    # 认证上下文
│   ├── config.js                  # 应用配置管理
│   ├── db.js                      # SQLite 初始化、建表、迁移
│   ├── constants.js               # 常量
│   ├── static.js                  # 静态文件服务
│   ├── routes/
│   │   ├── index.js               # 路由挂载
│   │   ├── auth.routes.js         # 认证 API
│   │   ├── tasks.routes.js        # 任务 CRUD + 触发
│   │   ├── runs.routes.js         # 运行记录
│   │   ├── files.routes.js        # 文件管理
│   │   ├── config.routes.js       # 系统配置
│   │   └── backup.routes.js       # 备份恢复
│   ├── stores/
│   │   ├── taskStore.js           # 任务表操作
│   │   └── runStore.js            # 运行记录表操作
│   ├── services/
│   │   ├── taskRunner.js          # 核心: 本地目录扫描 + STRM 生成
│   │   ├── fileManager.js         # 文件浏览/删除
│   │   ├── backupService.js       # 备份导出/导入
│   │   └── maintenance.js         # 定时日志清理
│   ├── ws/
│   │   └── runEvents.js           # WebSocket 实时日志
│   └── utils/
│       ├── id.js                  # ID 生成、哈希
│       ├── paths.js               # 路径安全校验
│       ├── validators.js          # 通用校验
│       ├── errors.js              # 错误格式化
│       └── time.js                # 时间工具
├── public/
│   ├── index.html                 # 主页面
│   ├── app.js                     # 前端应用逻辑
│   └── style.css                  # 样式
├── Dockerfile
├── docker-compose.yml
└── .gitignore
```

---

## Task 1: 项目脚手架与数据库初始化

**Files:**
- Create: `package.json`
- Create: `server.js`
- Create: `server/constants.js`
- Create: `server/db.js`
- Create: `server/utils/id.js`
- Create: `server/utils/time.js`
- Create: `server/utils/errors.js`
- Create: `.gitignore`

**Interfaces:**
- Produces: `createDatabase(path)` → Database instance
- Produces: `createTables(db)` → void
- Produces: `createSettingsStore(db)` → `{ getSetting, setSetting }`
- Produces: `hashValue(value)` → string
- Produces: `generateId(prefix)` → string
- Produces: `now()` → ISO string
- Produces: `formatError(error)` → string

- [ ] **Step 1: 初始化项目**

```bash
cd /vol1/1000/appdata/strmg
npm init -y
```

- [ ] **Step 2: 安装依赖**

```bash
npm install express@5 better-sqlite3 node-cron cors
```

- [ ] **Step 3: 配置 package.json**

编辑 `package.json`:
```json
{
  "name": "strmg",
  "version": "1.0.0",
  "private": true,
  "type": "module",
  "engines": { "node": ">=20.19" },
  "scripts": {
    "dev": "node --watch server.js",
    "start": "node server.js",
    "test": "node --test server/**/*.test.js"
  },
  "dependencies": {
    "better-sqlite3": "^12.10.0",
    "cors": "^2.8.6",
    "express": "^5.2.1",
    "node-cron": "^4.2.1"
  }
}
```

- [ ] **Step 4: 创建 .gitignore**

```
node_modules/
data/
dist/
*.sqlite
.env
```

- [ ] **Step 5: 创建 server/constants.js**

```javascript
import path from 'node:path';

export const DEFAULT_ADMIN_USERNAME = 'admin';
export const DEFAULT_ADMIN_PASSWORD = '';
export const DEFAULT_DOWNLOAD_EXTENSIONS = 'mp4,mkv,flac,mp3,wav,avi,ts,rmvb,wmv';
export const DEFAULT_SUBTITLE_EXTENSIONS = 'srt,ass,ssa,idx';
export const DEFAULT_LOG_CLEANUP_ENABLED = true;
export const DEFAULT_LOG_RETENTION_DAYS = 30;
export const DEFAULT_TIMEZONE = 'Asia/Shanghai';
export const MAX_RUN_HISTORY = 500;

export const ENV_PORT = Number.parseInt(process.env.PORT, 10) || 4200;
export const ENV_DATABASE_PATH = process.env.DATABASE_PATH || '';
export const RESET_ADMIN_PASSWORD = process.env.RESET_ADMIN_PASSWORD === 'true';

export function resolveProjectPaths(projectRoot) {
  return {
    databasePath: ENV_DATABASE_PATH || path.join(projectRoot, 'data', 'database.sqlite'),
    publicPath: path.join(projectRoot, 'public'),
  };
}
```

- [ ] **Step 6: 创建 server/utils/time.js**

```javascript
export function now() {
  return new Date().toISOString();
}

export function delay(ms) {
  return new Promise((resolve) => { setTimeout(resolve, ms); });
}
```

- [ ] **Step 7: 创建 server/utils/errors.js**

```javascript
export function formatError(error) {
  return error instanceof Error ? error.message : String(error);
}
```

- [ ] **Step 8: 创建 server/utils/id.js**

```javascript
import crypto from 'node:crypto';

export function hashValue(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function generateId(prefix) {
  return `${prefix}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
}
```

- [ ] **Step 9: 创建 server/db.js**

```javascript
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { now } from './utils/time.js';

export function createDatabase(databasePath) {
  fs.mkdirSync(path.dirname(databasePath), { recursive: true });
  const db = new Database(databasePath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  return db;
}

export function createTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      source_path TEXT NOT NULL,
      target_path TEXT NOT NULL,
      cron TEXT NOT NULL DEFAULT '',
      max_concurrency INTEGER NOT NULL DEFAULT 5,
      download_extensions TEXT NOT NULL DEFAULT 'mp4,mkv',
      download_subtitles INTEGER NOT NULL DEFAULT 0,
      overwrite_existing INTEGER NOT NULL DEFAULT 0,
      enabled INTEGER NOT NULL DEFAULT 1,
      strm_format TEXT NOT NULL DEFAULT 'relative',
      custom_url_prefix TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      last_run_at TEXT
    );

    CREATE TABLE IF NOT EXISTS runs (
      id TEXT PRIMARY KEY,
      task_id INTEGER NOT NULL,
      task_name TEXT NOT NULL,
      trigger_type TEXT NOT NULL,
      started_at TEXT NOT NULL,
      completed_at TEXT,
      status TEXT NOT NULL,
      message TEXT NOT NULL,
      details TEXT NOT NULL DEFAULT '[]',
      processed_count INTEGER NOT NULL DEFAULT 0,
      subtitle_count INTEGER NOT NULL DEFAULT 0,
      skipped_count INTEGER NOT NULL DEFAULT 0,
      failure_count INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY(task_id) REFERENCES tasks(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS run_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id TEXT NOT NULL,
      line_index INTEGER NOT NULL,
      message TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY(run_id) REFERENCES runs(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_run_logs_run_id ON run_logs(run_id, line_index);
    CREATE INDEX IF NOT EXISTS idx_runs_task_id ON runs(task_id);
    CREATE INDEX IF NOT EXISTS idx_runs_started_at ON runs(started_at DESC);

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);
}

export function createSettingsStore(db) {
  return {
    getSetting(key) {
      const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
      return row ? row.value : null;
    },
    setSetting(key, value) {
      db.prepare(`
        INSERT INTO settings (key, value) VALUES (?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
      `).run(key, value);
    },
  };
}
```

- [ ] **Step 10: 创建 server.js**

```javascript
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from './server/bootstrap.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const { server, port } = createServer(__dirname);

server.listen(port, () => {
  console.log(`strmg listening on http://localhost:${port}`);
});
```

- [ ] **Step 11: 创建最小 bootstrap.js 并验证启动**

```javascript
import express from 'express';
import cors from 'cors';
import http from 'node:http';
import { createDatabase, createTables, createSettingsStore } from './db.js';
import { resolveProjectPaths, ENV_PORT } from './constants.js';

export function createServer(projectRoot) {
  const { databasePath, publicPath } = resolveProjectPaths(projectRoot);
  const app = express();
  const server = http.createServer(app);
  const db = createDatabase(databasePath);
  createTables(db);

  app.use(cors());
  app.use(express.json());

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, databasePath });
  });

  return { app, server, port: ENV_PORT };
}
```

- [ ] **Step 12: 验证启动**

```bash
cd /vol1/1000/appdata/strmg
node server.js &
curl http://localhost:4200/api/health
# 预期: {"ok":true,"databasePath":"..."}
kill %1
```

- [ ] **Step 13: 提交**

```bash
cd /vol1/1000/appdata/strmg
git init
git add -A
git commit -m "feat: project scaffold with database initialization"
```

---

## Task 2: 认证系统

**Files:**
- Create: `server/auth.js`
- Create: `server/utils/validators.js`
- Create: `server/utils/paths.js`
- Create: `server/routes/auth.routes.js`
- Modify: `server/bootstrap.js`
- Modify: `server/routes/index.js` (新建)

**Interfaces:**
- Produces: `createAuthContext({ getSetting, setSetting })` → `{ requireAuth, verifyPassword, setAdminPassword, issueSession, clearSession, shouldForcePasswordChange }`
- Produces: `sanitizeText(value)` → string
- Produces: `parseBoolean(value)` → boolean
- Produces: `isSafePathPart(name)` → boolean
- Produces: `normalizeRemotePath(value)` → string

- [ ] **Step 1: 创建 server/utils/validators.js**

```javascript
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

export function clampInteger(value, min, max) {
  const parsed = Number.parseInt(String(value), 10);
  if (Number.isNaN(parsed)) return min;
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
```

- [ ] **Step 2: 创建 server/utils/paths.js**

```javascript
export function normalizeRemotePath(value) {
  const normalized = String(value || '').replace(/\\/g, '/').replace(/\/+/g, '/').trim();
  if (!normalized) return '/';
  return normalized.startsWith('/') ? normalized : `/${normalized}`;
}

export function isSafePathPart(name) {
  return Boolean(name) && name !== '.' && name !== '..' && !/[\\/]/.test(name);
}
```

- [ ] **Step 3: 创建 server/auth.js**

```javascript
import crypto from 'node:crypto';
import { hashValue } from './utils/id.js';

export function createAuthContext({ getSetting, setSetting }) {
  function shouldForcePasswordChange() {
    return getSetting('force_password_change') === '1';
  }

  function verifyPassword(password) {
    const hash = getSetting('admin_password_hash');
    return Boolean(hash) && hash === hashValue(password);
  }

  function setAdminPassword(password) {
    setSetting('admin_password_hash', hashValue(password));
    setSetting('force_password_change', '0');
  }

  function issueSession() {
    const token = crypto.randomBytes(24).toString('hex');
    setSetting('session_token_hash', hashValue(token));
    return token;
  }

  function clearSession() {
    setSetting('session_token_hash', '');
  }

  function requireAuth(options = {}) {
    return (req, res, next) => {
      const authHeader = req.headers.authorization;
      const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
      if (!token) {
        return res.status(401).json({ code: 'UNAUTHORIZED', error: '请先登录。' });
      }

      const tokenHash = getSetting('session_token_hash');
      if (!tokenHash || tokenHash !== hashValue(token)) {
        return res.status(401).json({ code: 'UNAUTHORIZED', error: '登录状态已失效。' });
      }

      if (shouldForcePasswordChange() && !options.allowWhenPasswordChangeRequired) {
        return res.status(403).json({ code: 'PASSWORD_CHANGE_REQUIRED', error: '请先设置管理员密码。' });
      }

      next();
    };
  }

  return { shouldForcePasswordChange, verifyPassword, setAdminPassword, issueSession, clearSession, requireAuth };
}
```

- [ ] **Step 4: 创建 server/routes/auth.routes.js**

```javascript
import { Router } from 'express';
import { sanitizeText } from '../utils/validators.js';
import { DEFAULT_ADMIN_USERNAME } from '../constants.js';

export function createAuthRouter(deps) {
  const {
    defaultAdminUsername, requireAuth, shouldForcePasswordChange,
    verifyPassword, setAdminPassword, issueSession, clearSession,
  } = deps;
  const router = Router();

  router.get('/setup-required', (_req, res) => {
    res.json({ required: shouldForcePasswordChange() });
  });

  router.post('/setup-password', (req, res) => {
    const newPassword = sanitizeText(req.body?.newPassword);
    if (!newPassword || newPassword.length < 8) {
      return res.status(400).json({ error: '密码至少需要 8 个字符。' });
    }
    setAdminPassword(newPassword);
    const token = issueSession();
    res.json({ token, username: defaultAdminUsername, mustChangePassword: false });
  });

  router.post('/login', (req, res) => {
    const password = sanitizeText(req.body?.password);
    if (!password) return res.status(400).json({ error: '请输入密码。' });
    if (!verifyPassword(password)) return res.status(401).json({ error: '密码错误。' });
    if (shouldForcePasswordChange()) {
      const token = issueSession();
      return res.json({ token, username: defaultAdminUsername, mustChangePassword: true });
    }
    const token = issueSession();
    res.json({ token, username: defaultAdminUsername, mustChangePassword: false });
  });

  router.get('/me', requireAuth(), (req, res) => {
    res.json({ username: defaultAdminUsername, mustChangePassword: shouldForcePasswordChange() });
  });

  router.post('/logout', requireAuth(), (_req, res) => {
    clearSession();
    res.json({ ok: true });
  });

  router.put('/password', requireAuth(), (req, res) => {
    const newPassword = sanitizeText(req.body?.newPassword);
    if (!newPassword || newPassword.length < 8) {
      return res.status(400).json({ error: '密码至少需要 8 个字符。' });
    }
    setAdminPassword(newPassword);
    const token = issueSession();
    res.json({ token, username: defaultAdminUsername, mustChangePassword: false });
  });

  return router;
}
```

- [ ] **Step 5: 创建 server/routes/index.js 并挂载认证路由**

```javascript
import { createAuthRouter } from './auth.routes.js';

export function mountApiRoutes(app, context) {
  const { auth, defaultAdminUsername } = context;

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.use('/api/auth', createAuthRouter({
    defaultAdminUsername,
    requireAuth: auth.requireAuth,
    shouldForcePasswordChange: auth.shouldForcePasswordChange,
    verifyPassword: auth.verifyPassword,
    setAdminPassword: auth.setAdminPassword,
    issueSession: auth.issueSession,
    clearSession: auth.clearSession,
  }));
}
```

- [ ] **Step 6: 更新 server/bootstrap.js 集成认证**

```javascript
import express from 'express';
import cors from 'cors';
import http from 'node:http';
import { createAuthContext } from './auth.js';
import { createDatabase, createTables, createSettingsStore } from './db.js';
import { mountApiRoutes } from './routes/index.js';
import { hashValue } from './utils/id.js';
import {
  DEFAULT_ADMIN_PASSWORD, DEFAULT_ADMIN_USERNAME,
  RESET_ADMIN_PASSWORD, ENV_PORT, resolveProjectPaths,
} from './constants.js';

export function createServer(projectRoot) {
  const { databasePath, publicPath } = resolveProjectPaths(projectRoot);
  const app = express();
  const server = http.createServer(app);
  const db = createDatabase(databasePath);
  const { getSetting, setSetting } = createSettingsStore(db);
  createTables(db);

  const auth = createAuthContext({ getSetting, setSetting });

  app.use(cors());
  app.use(express.json());

  // 初始化管理员密码
  if (!getSetting('admin_password_hash')) {
    setSetting('admin_password_hash', hashValue(DEFAULT_ADMIN_PASSWORD));
  }
  if (RESET_ADMIN_PASSWORD) {
    setSetting('admin_password_hash', hashValue(DEFAULT_ADMIN_PASSWORD));
    setSetting('force_password_change', '1');
    setSetting('session_token_hash', '');
  }
  if (!getSetting('force_password_change')) setSetting('force_password_change', '1');
  if (!getSetting('session_token_hash')) setSetting('session_token_hash', '');

  mountApiRoutes(app, { auth, defaultAdminUsername: DEFAULT_ADMIN_USERNAME });

  // 静态文件
  app.use(express.static(publicPath));
  app.get('*', (_req, res) => {
    res.sendFile('index.html', { root: publicPath });
  });

  return { app, server, port: ENV_PORT };
}
```

- [ ] **Step 7: 验证认证流程**

```bash
cd /vol1/1000/appdata/strmg
node server.js &
# 检查是否需要设置密码
curl http://localhost:4200/api/auth/setup-required
# 预期: {"required":true}
# 设置密码
curl -X POST http://localhost:4200/api/auth/setup-password \
  -H 'Content-Type: application/json' \
  -d '{"newPassword":"test1234"}'
# 预期: {"token":"...","username":"admin","mustChangePassword":false}
kill %1
```

- [ ] **Step 8: 提交**

```bash
git add -A
git commit -m "feat: authentication system with password setup and session management"
```

---

## Task 3: 任务数据层与配置管理

**Files:**
- Create: `server/stores/taskStore.js`
- Create: `server/config.js`
- Create: `server/routes/config.routes.js`
- Modify: `server/routes/index.js`

**Interfaces:**
- Produces: `createTaskStore({ db })` → `{ loadTasks, getTaskById, createTaskRecord, updateTaskRecord, removeTaskRecord, updateTaskLastRunAt, normalizeTaskPayload }`
- Produces: `createAppConfigManager({ getSetting, setSetting, ... })` → `{ getConfiguredTimezone, getConfiguredPort, getAppConfigPayload, normalizeAppConfigPayload, applyAppConfig }`

- [ ] **Step 1: 创建 server/config.js**

```javascript
import { clampInteger, isValidTimezone, normalizeTimezone, parseBoolean, sanitizeText } from './utils/validators.js';

export function createAppConfigManager(options) {
  const {
    getSetting, setSetting, envPort, defaultLogCleanupEnabled,
    defaultLogRetentionDays, defaultTimezone, getRuntimePort, onApply,
  } = options;

  function ensureAppSettings() {
    if (!getSetting('app_port')) setSetting('app_port', String(envPort));
    if (!getSetting('log_cleanup_enabled')) setSetting('log_cleanup_enabled', defaultLogCleanupEnabled ? '1' : '0');
    if (!getSetting('log_retention_days')) setSetting('log_retention_days', String(defaultLogRetentionDays));
    if (!getSetting('timezone')) setSetting('timezone', normalizeTimezone(process.env.TZ) || defaultTimezone);
  }

  function getConfiguredPort() { return clampInteger(getSetting('app_port') || envPort, 1, 65535); }
  function getLogCleanupEnabled() { return parseBoolean(getSetting('log_cleanup_enabled') ?? '1'); }
  function getLogRetentionDays() { return clampInteger(getSetting('log_retention_days') || defaultLogRetentionDays, 1, 3650); }
  function getConfiguredTimezone() { return normalizeTimezone(getSetting('timezone') || process.env.TZ) || defaultTimezone; }

  function getAppConfigPayload() {
    return {
      port: getConfiguredPort(),
      runtimePort: getRuntimePort() || envPort,
      logCleanupEnabled: getLogCleanupEnabled(),
      logRetentionDays: getLogRetentionDays(),
      timezone: getConfiguredTimezone(),
    };
  }

  function normalizeAppConfigPayload(input, fallback = getAppConfigPayload()) {
    const port = Number.parseInt(String(input?.port ?? fallback.port), 10);
    const logRetentionDays = Number.parseInt(String(input?.logRetentionDays ?? fallback.logRetentionDays), 10);
    const logCleanupEnabled = parseBoolean(input?.logCleanupEnabled ?? fallback.logCleanupEnabled);
    const timezone = normalizeTimezone(input?.timezone ?? fallback.timezone);
    const errors = [];
    if (!Number.isInteger(port) || port < 1 || port > 65535) errors.push('PORT 必须是 1-65535 的整数。');
    if (!Number.isInteger(logRetentionDays) || logRetentionDays < 1 || logRetentionDays > 3650) errors.push('日志保留天数必须是 1-3650。');
    if (!timezone || !isValidTimezone(timezone)) errors.push('时区无效。');
    return { errors, config: { port, logCleanupEnabled, logRetentionDays, timezone } };
  }

  function applyAppConfig(config) {
    setSetting('app_port', String(clampInteger(config.port, 1, 65535)));
    setSetting('log_cleanup_enabled', config.logCleanupEnabled ? '1' : '0');
    setSetting('log_retention_days', String(clampInteger(config.logRetentionDays, 1, 3650)));
    setSetting('timezone', normalizeTimezone(config.timezone));
    process.env.TZ = getConfiguredTimezone();
    onApply?.();
  }

  return { ensureAppSettings, getConfiguredPort, getLogCleanupEnabled, getLogRetentionDays, getConfiguredTimezone, getAppConfigPayload, normalizeAppConfigPayload, applyAppConfig };
}
```

- [ ] **Step 2: 创建 server/stores/taskStore.js**

```javascript
import { now } from '../utils/time.js';
import { clampInteger, normalizeExtensions, sanitizeText } from '../utils/validators.js';
import { normalizeRemotePath } from '../utils/paths.js';

export function normalizeTaskRow(row) {
  return {
    id: String(row.id),
    name: row.name,
    sourcePath: row.source_path,
    targetPath: row.target_path,
    cron: row.cron,
    maxConcurrency: Number(row.max_concurrency),
    downloadExtensions: row.download_extensions,
    downloadSubtitles: Boolean(row.download_subtitles),
    overwriteExisting: Boolean(row.overwrite_existing),
    enabled: Boolean(row.enabled),
    strmFormat: row.strm_format || 'relative',
    customUrlPrefix: row.custom_url_prefix || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastRunAt: row.last_run_at,
  };
}

export function createTaskStore({ db }) {
  function loadTasks() {
    return db.prepare('SELECT * FROM tasks ORDER BY created_at DESC').all().map(normalizeTaskRow);
  }

  function getTaskById(id) {
    const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
    return row ? normalizeTaskRow(row) : null;
  }

  function createTaskRecord(task) {
    const ts = now();
    const result = db.prepare(`
      INSERT INTO tasks (name, source_path, target_path, cron, max_concurrency,
        download_extensions, download_subtitles, overwrite_existing, enabled,
        strm_format, custom_url_prefix, created_at, updated_at, last_run_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      task.name, task.sourcePath, task.targetPath, task.cron,
      task.maxConcurrency, task.downloadExtensions, task.downloadSubtitles ? 1 : 0,
      task.overwriteExisting ? 1 : 0, task.enabled ? 1 : 0,
      task.strmFormat, task.customUrlPrefix, ts, ts, null,
    );
    return String(result.lastInsertRowid);
  }

  function updateTaskRecord(id, task) {
    db.prepare(`
      UPDATE tasks SET name=?, source_path=?, target_path=?, cron=?, max_concurrency=?,
        download_extensions=?, download_subtitles=?, overwrite_existing=?, enabled=?,
        strm_format=?, custom_url_prefix=?, updated_at=?
      WHERE id=?
    `).run(
      task.name, task.sourcePath, task.targetPath, task.cron,
      task.maxConcurrency, task.downloadExtensions, task.downloadSubtitles ? 1 : 0,
      task.overwriteExisting ? 1 : 0, task.enabled ? 1 : 0,
      task.strmFormat, task.customUrlPrefix, now(), id,
    );
  }

  function removeTaskRecord(id) {
    db.prepare('DELETE FROM tasks WHERE id = ?').run(id);
  }

  function updateTaskLastRunAt(id, value) {
    db.prepare('UPDATE tasks SET last_run_at = ?, updated_at = ? WHERE id = ?').run(value, now(), id);
  }

  function findDuplicateTask(sourcePath, targetPath, excludeId = null) {
    if (!sourcePath || !targetPath) return null;
    const row = excludeId
      ? db.prepare('SELECT id FROM tasks WHERE source_path=? AND target_path=? AND id!=?').get(sourcePath, targetPath, excludeId)
      : db.prepare('SELECT id FROM tasks WHERE source_path=? AND target_path=?').get(sourcePath, targetPath);
    return row ? String(row.id) : null;
  }

  function normalizeTaskPayload(input, existing = null) {
    const name = sanitizeText(input?.name ?? existing?.name ?? '');
    const sourcePath = normalizeRemotePath(input?.sourcePath ?? existing?.sourcePath ?? '/');
    const targetPath = sanitizeText(input?.targetPath ?? existing?.targetPath ?? '');
    const cronExpr = sanitizeText(input?.cron ?? existing?.cron ?? '');
    const maxConcurrency = clampInteger(input?.maxConcurrency ?? existing?.maxConcurrency ?? 5, 1, 50);
    const downloadExtensions = normalizeExtensions(input?.downloadExtensions ?? existing?.downloadExtensions ?? 'mp4,mkv');
    const downloadSubtitles = Boolean(input?.downloadSubtitles ?? existing?.downloadSubtitles ?? false);
    const overwriteExisting = Boolean(input?.overwriteExisting ?? existing?.overwriteExisting ?? false);
    const enabled = input?.enabled !== undefined ? Boolean(input.enabled) : (existing?.enabled ?? true);
    const strmFormat = sanitizeText(input?.strmFormat ?? existing?.strmFormat ?? 'relative');
    const customUrlPrefix = sanitizeText(input?.customUrlPrefix ?? existing?.customUrlPrefix ?? '');
    const errors = [];

    if (!name) errors.push('任务名称不能为空。');
    if (!targetPath) errors.push('目标输出目录不能为空。');
    if (!downloadExtensions) errors.push('下载后缀不能为空。');
    if (cronExpr) {
      try { const cron = await import('node-cron'); if (!cron.validate(cronExpr)) errors.push('Cron 表达式无效。'); } catch {}
    }
    if (!['relative', 'absolute', 'fileuri', 'custom'].includes(strmFormat)) {
      errors.push('STRM 格式无效。');
    }
    if (strmFormat === 'custom' && !customUrlPrefix) {
      errors.push('自定义格式需要填写 URL 前缀。');
    }
    if (sourcePath && targetPath) {
      const dup = findDuplicateTask(sourcePath, targetPath, existing?.id || null);
      if (dup) errors.push('相同源目录和输出目录的任务已存在。');
    }

    return { errors, task: { name, sourcePath, targetPath, cron: cronExpr, maxConcurrency, downloadExtensions, downloadSubtitles, overwriteExisting, enabled, strmFormat, customUrlPrefix } };
  }

  return { loadTasks, getTaskById, createTaskRecord, updateTaskRecord, removeTaskRecord, updateTaskLastRunAt, normalizeTaskPayload };
}
```

注意: `normalizeTaskPayload` 中的 cron 校验需要异步导入，但这里为了简化改为同步方式。实际实现时将 cron 校验移到 route 层。

修正 `normalizeTaskPayload` 中的 cron 校验:

```javascript
// 将 cron 校验改为在 route 层处理，或预导入
import cron from 'node-cron';

// 在函数内部:
if (cronExpr && !cron.validate(cronExpr)) errors.push('Cron 表达式无效。');
```

- [ ] **Step 3: 创建 server/routes/config.routes.js**

```javascript
import { Router } from 'express';

export function createConfigRouter(deps) {
  const { requireAuth, getAppConfigPayload, normalizeAppConfigPayload, applyAppConfig } = deps;
  const router = Router();

  router.get('/', requireAuth(), (_req, res) => {
    res.json(getAppConfigPayload());
  });

  router.put('/', requireAuth(), (req, res) => {
    const { errors, config } = normalizeAppConfigPayload(req.body);
    if (errors.length) return res.status(400).json({ errors });
    applyAppConfig(config);
    res.json(getAppConfigPayload());
  });

  return router;
}
```

- [ ] **Step 4: 更新 routes/index.js 挂载配置路由**

在 `server/routes/index.js` 中添加:
```javascript
import { createConfigRouter } from './config.routes.js';

// 在 mountApiRoutes 中:
app.use('/api/config', createConfigRouter({
  requireAuth: auth.requireAuth,
  getAppConfigPayload: appConfig.getAppConfigPayload,
  normalizeAppConfigPayload: appConfig.normalizeAppConfigPayload,
  applyAppConfig: appConfig.applyAppConfig,
}));
```

- [ ] **Step 5: 更新 bootstrap.js 集成 config 和 taskStore**

在 `bootstrap.js` 中添加:
```javascript
import { createAppConfigManager } from './config.js';
import { createTaskStore } from './stores/taskStore.js';
import { DEFAULT_LOG_CLEANUP_ENABLED, DEFAULT_LOG_RETENTION_DAYS, DEFAULT_TIMEZONE } from './constants.js';

// 在 createServer 函数中:
let runtimePort = ENV_PORT;
const appConfig = createAppConfigManager({
  getSetting, setSetting, envPort: ENV_PORT,
  defaultLogCleanupEnabled: DEFAULT_LOG_CLEANUP_ENABLED,
  defaultLogRetentionDays: DEFAULT_LOG_RETENTION_DAYS,
  defaultTimezone: DEFAULT_TIMEZONE,
  getRuntimePort: () => runtimePort,
  onApply: () => taskRunner?.rescheduleTasks(),
});
appConfig.ensureAppSettings();

const taskStore = createTaskStore({ db });

// 传入 mountApiRoutes context
```

- [ ] **Step 6: 验证配置 API**

```bash
node server.js &
TOKEN=$(curl -s -X POST http://localhost:4200/api/auth/setup-password \
  -H 'Content-Type: application/json' -d '{"newPassword":"test1234"}' | jq -r .token)
curl -s http://localhost:4200/api/config -H "Authorization: Bearer $TOKEN"
# 预期: {"port":4200,"logCleanupEnabled":true,...}
kill %1
```

- [ ] **Step 7: 提交**

```bash
git add -A
git commit -m "feat: task store, config management, and settings API"
```

---

## Task 4: 核心扫描引擎 — 本地目录扫描与 STRM 生成

**Files:**
- Create: `server/services/taskRunner.js`

**Interfaces:**
- Consumes: `createTaskStore` methods, `createRunStore` methods
- Produces: `createTaskRunner(options)` → `{ scheduleTask, rescheduleTasks, stopScheduledTask, startTaskRun, stopAllScheduledTasks }`

这是项目的核心引擎。扫描本地目录，生成 .strm 文件。

- [ ] **Step 1: 创建 server/services/taskRunner.js**

```javascript
import fs from 'node:fs';
import path from 'node:path';
import cron from 'node-cron';
import { generateId } from '../utils/id.js';
import { isSafePathPart } from '../utils/paths.js';
import { delay, now } from '../utils/time.js';
import { buildExtensionSet, hasExtension } from './openlistUrl.js';

export function createTaskRunner(options) {
  const {
    activeRuns, defaultDownloadExtensions, defaultSubtitleExtensions,
    formatError, getConfiguredTimezone,
    getTaskById, loadTasks, updateTaskLastRunAt,
    createRunRecord, updateRunRecord, appendRunLog,
    broadcastRunSnapshot, broadcastRunPatch, startMaintenanceJobs,
  } = options;

  const scheduledJobs = new Map();

  // ===== 调度 =====

  function scheduleTask(task) {
    stopScheduledTask(task.id);
    if (!task.enabled || !task.cron || !cron.validate(task.cron)) return;
    const job = cron.schedule(task.cron, () => {
      startTaskRun(task.id, 'schedule').catch(err => console.error(`Scheduled task ${task.id} failed:`, err));
    }, { timezone: getConfiguredTimezone() });
    scheduledJobs.set(task.id, job);
  }

  function rescheduleTasks() {
    loadTasks().forEach(scheduleTask);
    startMaintenanceJobs();
  }

  function stopScheduledTask(taskId) {
    const existing = scheduledJobs.get(taskId);
    if (existing) { existing.stop(); scheduledJobs.delete(taskId); }
  }

  function stopAllScheduledTasks() {
    Array.from(scheduledJobs.keys()).forEach(stopScheduledTask);
  }

  // ===== 运行记录广播 =====

  function updateRunRecordAndBroadcast(runId, values, appendedDetails = []) {
    updateRunRecord(runId, values);
    const patch = {};
    if ('completed_at' in values) patch.completedAt = values.completed_at;
    if ('status' in values) patch.status = values.status;
    if ('message' in values) patch.message = values.message;
    if ('processed_count' in values) patch.processedCount = Number(values.processed_count || 0);
    if ('subtitle_count' in values) patch.subtitleCount = Number(values.subtitle_count || 0);
    if ('skipped_count' in values) patch.skippedCount = Number(values.skipped_count || 0);
    if ('failure_count' in values) patch.failureCount = Number(values.failure_count || 0);
    if (appendedDetails.length) patch.details = appendedDetails;
    broadcastRunPatch(runId, patch);
  }

  // ===== 任务执行 =====

  async function startTaskRun(taskId, triggerType) {
    const task = getTaskById(taskId);
    if (!task) { const e = new Error('任务不存在。'); e.status = 404; throw e; }
    if (!task.enabled && triggerType === 'schedule') return null;
    if (!task.enabled) { const e = new Error('任务已禁用。'); e.status = 409; throw e; }
    if (activeRuns.has(task.id)) {
      if (triggerType === 'schedule') return null;
      const e = new Error('任务运行中。'); e.status = 409; throw e;
    }

    const run = {
      id: generateId(task.id), taskId: task.id, taskName: task.name,
      triggerType, startedAt: now(), completedAt: null, status: 'running',
      message: triggerType === 'manual' ? '手动触发，执行中。' : '定时触发，执行中。',
      details: [], processedCount: 0, subtitleCount: 0, skippedCount: 0, failureCount: 0,
    };
    createRunRecord(run);
    broadcastRunSnapshot(run.id);
    activeRuns.add(task.id);

    executeTaskRun(task, run).finally(() => activeRuns.delete(task.id));
    return run;
  }

  async function executeTaskRun(task, run) {
    const details = [];
    const summary = { processedCount: 0, subtitleCount: 0, skippedCount: 0, failureCount: 0 };
    const progress = createRunProgress(run.id, details, summary);
    const extensionSet = buildExtensionSet(task.downloadExtensions);
    const subtitleSet = buildExtensionSet(defaultSubtitleExtensions);

    try {
      await fs.promises.mkdir(task.targetPath, { recursive: true });

      const stat = await fs.promises.stat(task.sourcePath);
      if (stat.isFile()) {
        await processFile({ task, filePath: task.sourcePath, relativeDir: '', progress, extensionSet, subtitleSet });
      } else {
        await scanDirectory({ task, dirPath: task.sourcePath, relativeDir: '', progress, extensionSet, subtitleSet });
      }

      const completedAt = now();
      progress.flush();
      updateRunRecordAndBroadcast(run.id, {
        completed_at: completedAt,
        status: summary.failureCount > 0 ? 'error' : 'success',
        message: summary.failureCount > 0
          ? `完成，${summary.failureCount} 个失败`
          : `完成，生成 ${summary.processedCount} 个 STRM，字幕 ${summary.subtitleCount} 个`,
        details: JSON.stringify(details.slice(0, 300)),
        processed_count: summary.processedCount,
        subtitle_count: summary.subtitleCount,
        skipped_count: summary.skippedCount,
        failure_count: summary.failureCount,
      });
      updateTaskLastRunAt(task.id, completedAt);
    } catch (error) {
      progress.flush();
      updateRunRecordAndBroadcast(run.id, {
        completed_at: now(), status: 'error', message: formatError(error),
        details: JSON.stringify(details.slice(0, 300)),
        processed_count: summary.processedCount, subtitle_count: summary.subtitleCount,
        skipped_count: summary.skippedCount, failure_count: 1,
      });
    }
  }

  async function scanDirectory({ task, dirPath, relativeDir, progress, extensionSet, subtitleSet }) {
    const entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      if (!isSafePathPart(entry.name)) continue;
      const fullPath = path.join(dirPath, entry.name);
      const relDir = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        await scanDirectory({ task, dirPath: fullPath, relativeDir: relDir, progress, extensionSet, subtitleSet });
      } else if (entry.isFile()) {
        await processFile({ task, filePath: fullPath, relativeDir, progress, extensionSet, subtitleSet });
      }
    }
  }

  async function processFile({ task, filePath, relativeDir, progress, extensionSet, subtitleSet }) {
    const fileName = path.basename(filePath);

    // 字幕文件处理
    if (hasExtension(fileName, subtitleSet) && task.downloadSubtitles) {
      const targetDir = path.join(task.targetPath, relativeDir);
      await fs.promises.mkdir(targetDir, { recursive: true });
      const targetPath = path.join(targetDir, fileName);
      if (!task.overwriteExisting && await fileExists(targetPath)) {
        progress.summary.skippedCount++;
        progress.addDetail(`${fileName} 字幕已存在，跳过`);
        return;
      }
      await fs.promises.copyFile(filePath, targetPath);
      progress.summary.subtitleCount++;
      progress.addDetail(`${fileName} 字幕复制成功`);
      return;
    }

    // 媒体文件 → 生成 STRM
    if (!hasExtension(fileName, extensionSet)) return;

    const targetDir = path.join(task.targetPath, relativeDir);
    await fs.promises.mkdir(targetDir, { recursive: true });
    const strmName = fileName.replace(/\.[^.]+$/i, '.strm');
    const strmPath = path.join(targetDir, strmName);

    if (!task.overwriteExisting && await fileExists(strmPath)) {
      progress.summary.skippedCount++;
      progress.addDetail(`${strmName} 已存在，跳过`);
      return;
    }

    const strmContent = buildStrmContent({ task, filePath, relativeDir, fileName });
    await fs.promises.writeFile(strmPath, strmContent, 'utf8');
    progress.summary.processedCount++;
    progress.addDetail(`${strmName} 创建成功`);
  }

  function buildStrmContent({ task, filePath, relativeDir, fileName }) {
    switch (task.strmFormat) {
      case 'absolute':
        return filePath;
      case 'fileuri':
        return `file://${filePath}`;
      case 'custom': {
        const relPath = relativeDir ? `${relativeDir}/${fileName}` : fileName;
        const prefix = task.customUrlPrefix.replace(/\/+$/, '');
        return `${prefix}/${relPath}`;
      }
      case 'relative':
      default: {
        return relativeDir ? `${relativeDir}/${fileName}` : fileName;
      }
    }
  }

  // ===== 进度管理 =====

  function createRunProgress(runId, details, summary) {
    let timer = null;
    let pendingDetails = [];
    const write = () => {
      const appended = pendingDetails;
      pendingDetails = [];
      updateRunRecordAndBroadcast(runId, {
        details: JSON.stringify(details.slice(0, 300)),
        processed_count: summary.processedCount, subtitle_count: summary.subtitleCount,
        skipped_count: summary.skippedCount, failure_count: summary.failureCount,
      }, appended);
    };
    return {
      details, summary,
      addDetail(message) {
        const timed = `${formatLogTimestamp()} ${message}`;
        details.push(timed);
        pendingDetails.push(timed);
        appendRunLog(runId, timed);
        this.changed();
      },
      changed() { if (!timer) timer = setTimeout(() => { timer = null; write(); }, 300); },
      flush() { if (timer) { clearTimeout(timer); timer = null; } write(); },
    };
  }

  function formatLogTimestamp() {
    const parts = new Intl.DateTimeFormat('zh-CN', {
      timeZone: getConfiguredTimezone(), year: 'numeric', month: 'numeric', day: 'numeric',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
    }).formatToParts(new Date());
    const v = (type) => parts.find(p => p.type === type)?.value || '';
    return `${v('year')}.${v('month')}.${v('day')} ${v('hour')}:${v('minute')}:${v('second')}`;
  }

  return { scheduleTask, rescheduleTasks, stopScheduledTask, startTaskRun, stopAllScheduledTasks };
}

async function fileExists(p) {
  try { await fs.promises.access(p); return true; } catch { return false; }
}
```

- [ ] **Step 2: 创建 server/services/openlistUrl.js (扩展名工具)**

```javascript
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
```

- [ ] **Step 3: 提交**

```bash
git add -A
git commit -m "feat: local directory scanner and STRM generation engine"
```

---

## Task 5: 运行记录存储与 WebSocket 实时日志

**Files:**
- Create: `server/stores/runStore.js`
- Create: `server/ws/runEvents.js`
- Create: `server/services/maintenance.js`

**Interfaces:**
- Produces: `createRunStore({ db, ... })` → `{ createRunRecord, updateRunRecord, appendRunLog, loadRuns, getRunById, deleteRunRecords, cleanupExpiredRuns }`
- Produces: `createRunEventHub({ getSetting, getRunById, hashValue, sanitizeText })` → `{ handleWebSocketUpgrade, broadcastRunSnapshot, broadcastRunPatch }`
- Produces: `createMaintenanceService({ cleanupExpiredRuns, getConfiguredTimezone })` → `{ startMaintenanceJobs }`

- [ ] **Step 1: 创建 server/stores/runStore.js**

```javascript
import { now } from '../utils/time.js';
import { safeParseJsonArray, sanitizeText } from '../utils/validators.js';

export function createRunStore({ db, maxRunHistory, getLogCleanupEnabled, getLogRetentionDays }) {
  const insertRunLog = db.prepare('INSERT INTO run_logs (run_id, line_index, message, created_at) VALUES (?, ?, ?, ?)');
  let runCountSincePrune = 0;

  function createRunRecord(run) {
    const tx = db.transaction(() => {
      db.prepare(`
        INSERT INTO runs (id, task_id, task_name, trigger_type, started_at, completed_at, status, message, details,
          processed_count, subtitle_count, skipped_count, failure_count)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(run.id, run.taskId, run.taskName, run.triggerType, run.startedAt, run.completedAt,
        run.status, run.message, JSON.stringify(run.details || []),
        run.processedCount || 0, run.subtitleCount || 0, run.skippedCount || 0, run.failureCount || 0);
      (run.details || []).forEach((msg, i) => insertRunLog.run(run.id, i, String(msg || ''), now()));
    });
    tx();
    runCountSincePrune++;
    if (runCountSincePrune >= 10) { pruneRuns(); runCountSincePrune = 0; }
  }

  function updateRunRecord(runId, values) {
    const normalized = { ...values };
    if (Array.isArray(values.details)) {
      const existingCount = Number(db.prepare('SELECT COUNT(*) AS c FROM run_logs WHERE run_id=?').get(runId)?.c || 0);
      const newMsgs = values.details.slice(existingCount);
      if (newMsgs.length) {
        const tx = db.transaction(() => {
          newMsgs.forEach((msg, i) => insertRunLog.run(runId, existingCount + i, String(msg || ''), now()));
        });
        tx();
      }
      normalized.details = JSON.stringify(values.details.slice(-300));
    }
    const keys = Object.keys(normalized);
    if (!keys.length) return;
    db.prepare(`UPDATE runs SET ${keys.map(k => `${k}=?`).join(', ')} WHERE id=?`).run(
      ...keys.map(k => normalized[k]), runId);
  }

  function appendRunLog(runId, message) {
    const nextIdx = Number(db.prepare('SELECT COALESCE(MAX(line_index),-1)+1 AS n FROM run_logs WHERE run_id=?').get(runId)?.n || 0);
    insertRunLog.run(runId, nextIdx, String(message || ''), now());
  }

  function mapRunRow(row) {
    const logRows = db.prepare('SELECT message FROM run_logs WHERE run_id=? ORDER BY line_index ASC').all(row.id);
    const logs = logRows.map(r => r.message);
    return {
      id: row.id, taskId: row.task_id, taskName: row.task_name,
      triggerType: row.trigger_type, startedAt: row.started_at, completedAt: row.completed_at,
      status: row.status, message: row.message,
      details: logs.length ? logs : safeParseJsonArray(row.details),
      processedCount: Number(row.processed_count), subtitleCount: Number(row.subtitle_count),
      skippedCount: Number(row.skipped_count), failureCount: Number(row.failure_count),
    };
  }

  function loadRuns() {
    return db.prepare('SELECT * FROM runs ORDER BY started_at DESC').all().map(mapRunRow);
  }

  function loadRunsByTask(taskId) {
    return db.prepare('SELECT * FROM runs WHERE task_id=? ORDER BY started_at DESC').all(taskId).map(mapRunRow);
  }

  function getRunById(id) {
    const row = db.prepare('SELECT * FROM runs WHERE id=?').get(id);
    return row ? mapRunRow(row) : null;
  }

  function deleteRunRecords(ids) {
    const runs = ids.map(id => getRunById(id)).filter(Boolean);
    if (runs.some(r => r.status === 'running')) {
      const e = new Error('运行中的记录不能删除。'); e.status = 409; throw e;
    }
    const targetIds = runs.map(r => r.id);
    if (!targetIds.length) return 0;
    const placeholders = targetIds.map(() => '?').join(',');
    const result = db.transaction(() => {
      db.prepare(`DELETE FROM run_logs WHERE run_id IN (${placeholders})`).run(...targetIds);
      return db.prepare(`DELETE FROM runs WHERE id IN (${placeholders})`).run(...targetIds);
    })();
    return Number(result.changes || 0);
  }

  function pruneRuns() {
    db.prepare(`DELETE FROM runs WHERE id NOT IN (SELECT id FROM runs ORDER BY started_at DESC LIMIT ?)`).run(maxRunHistory);
  }

  function cleanupExpiredRuns() {
    if (!getLogCleanupEnabled()) return 0;
    const cutoff = new Date(Date.now() - getLogRetentionDays() * 86400000).toISOString();
    return db.transaction(() => {
      db.prepare(`DELETE FROM run_logs WHERE run_id IN (SELECT id FROM runs WHERE status!='running' AND COALESCE(completed_at,started_at)<?)`).run(cutoff);
      return db.prepare(`DELETE FROM runs WHERE status!='running' AND COALESCE(completed_at,started_at)<?`).run(cutoff);
    })();
  }

  return { createRunRecord, updateRunRecord, appendRunLog, loadRuns, loadRunsByTask, getRunById, deleteRunRecords, cleanupExpiredRuns };
}
```

- [ ] **Step 2: 创建 server/ws/runEvents.js**

直接复用 strm-manager 的实现（手动 WebSocket，无第三方库）。内容与参考项目 `server/ws/runEvents.js` 相同。

```javascript
import crypto from 'node:crypto';

export function createRunEventHub({ getSetting, getRunById, hashValue, sanitizeText }) {
  const runSubscribers = new Map();
  const HEARTBEAT_INTERVAL = 30_000;
  let heartbeatTimer = null;

  function startHeartbeat() {
    if (heartbeatTimer) return;
    heartbeatTimer = setInterval(() => {
      if (!runSubscribers.size) { stopHeartbeat(); return; }
      for (const [, subs] of runSubscribers) {
        for (const client of subs) {
          if (!client.socket.destroyed) {
            try { client.socket.write(encodeFrame('', 0x9)); } catch { unsub(client); }
          }
        }
      }
    }, HEARTBEAT_INTERVAL);
  }

  function stopHeartbeat() { if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; } }

  function handleWebSocketUpgrade(req, socket) {
    if (!req.url?.startsWith('/ws/runs')) { socket.destroy(); return; }
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const token = sanitizeText(url.searchParams.get('token'));
    const tokenHash = getSetting('session_token_hash');
    if (!token || !tokenHash || tokenHash !== hashValue(token)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); socket.destroy(); return;
    }
    const key = req.headers['sec-websocket-key'];
    if (!key) { socket.destroy(); return; }
    const accept = crypto.createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.write(['HTTP/1.1 101 Switching Protocols','Upgrade: websocket','Connection: Upgrade',`Sec-WebSocket-Accept: ${accept}`,'',''].join('\r\n'));

    const client = { socket, runId: '' };
    socket.on('data', (buffer) => {
      const msg = decodeFrame(buffer);
      if (!msg) return;
      try {
        const payload = JSON.parse(msg);
        if (payload?.type !== 'subscribeRun') return;
        const runId = sanitizeText(payload.runId);
        if (!runId) return;
        unsub(client); client.runId = runId;
        if (!runSubscribers.has(runId)) runSubscribers.set(runId, new Set());
        runSubscribers.get(runId).add(client);
        const run = getRunById(runId);
        if (run) sendJson(socket, { type: 'runSnapshot', run });
      } catch {}
    });
    socket.on('close', () => unsub(client));
    socket.on('error', () => unsub(client));
    startHeartbeat();
  }

  function unsub(client) {
    if (!client.runId) return;
    const subs = runSubscribers.get(client.runId);
    if (subs) { subs.delete(client); if (!subs.size) runSubscribers.delete(client.runId); }
    client.runId = '';
  }

  function broadcastRunSnapshot(runId) {
    const subs = runSubscribers.get(runId);
    if (!subs?.size) return;
    const run = getRunById(runId);
    if (!run) return;
    for (const client of subs) sendJson(client.socket, { type: 'runSnapshot', run });
  }

  function broadcastRunPatch(runId, patch) {
    const subs = runSubscribers.get(runId);
    if (!subs?.size) return;
    for (const client of subs) sendJson(client.socket, { type: 'runPatch', runId, patch });
  }

  return { handleWebSocketUpgrade, broadcastRunSnapshot, broadcastRunPatch };
}

function sendJson(socket, payload) {
  if (socket.destroyed) return;
  socket.write(encodeFrame(JSON.stringify(payload)));
}

function encodeFrame(message, opcode = 0x1) {
  const payload = Buffer.from(message);
  const len = payload.length;
  const fin = 0x80 | opcode;
  if (len < 126) return Buffer.concat([Buffer.from([fin, len]), payload]);
  if (len < 65536) {
    const h = Buffer.alloc(4); h[0] = fin; h[1] = 126; h.writeUInt16BE(len, 2);
    return Buffer.concat([h, payload]);
  }
  const h = Buffer.alloc(10); h[0] = fin; h[1] = 127; h.writeBigUInt64BE(BigInt(len), 2);
  return Buffer.concat([h, payload]);
}

function decodeFrame(buffer) {
  if (buffer.length < 6) return '';
  const opcode = buffer[0] & 0x0f;
  if (opcode !== 0x1) return '';
  const masked = Boolean(buffer[1] & 0x80);
  let length = buffer[1] & 0x7f, offset = 2;
  if (length === 126) { length = buffer.readUInt16BE(offset); offset += 2; }
  else if (length === 127) { length = Number(buffer.readBigUInt64BE(offset)); offset += 8; }
  if (!masked || buffer.length < offset + 4 + length) return '';
  const mask = buffer.subarray(offset, offset + 4); offset += 4;
  const payload = Buffer.alloc(length);
  for (let i = 0; i < length; i++) payload[i] = buffer[offset + i] ^ mask[i % 4];
  return payload.toString('utf8');
}
```

- [ ] **Step 3: 创建 server/services/maintenance.js**

```javascript
import cron from 'node-cron';

export function createMaintenanceService({ cleanupExpiredRuns, getConfiguredTimezone }) {
  let maintenanceJob = null;

  function startMaintenanceJobs() {
    cleanupExpiredRuns();
    if (maintenanceJob) maintenanceJob.stop();
    maintenanceJob = cron.schedule('0 15 3 * * *', () => {
      try { cleanupExpiredRuns(); } catch (err) { console.error('Cleanup failed:', err); }
    }, { timezone: getConfiguredTimezone() });
  }

  return { startMaintenanceJobs };
}
```

- [ ] **Step 4: 更新 bootstrap.js 集成 runStore、ws、maintenance、taskRunner**

```javascript
import { createRunStore } from './stores/runStore.js';
import { createRunEventHub } from './ws/runEvents.js';
import { createMaintenanceService } from './services/maintenance.js';
import { createTaskRunner } from './services/taskRunner.js';
import { MAX_RUN_HISTORY } from './constants.js';

// 在 createServer 中:
const activeRuns = new Set();
const runStore = createRunStore({ db, maxRunHistory: MAX_RUN_HISTORY, getLogCleanupEnabled: appConfig.getLogCleanupEnabled, getLogRetentionDays: appConfig.getLogRetentionDays });
const runEvents = createRunEventHub({ getSetting, getRunById: runStore.getRunById, hashValue, sanitizeText });
const maintenance = createMaintenanceService({ cleanupExpiredRuns: runStore.cleanupExpiredRuns, getConfiguredTimezone: appConfig.getConfiguredTimezone });

const taskRunner = createTaskRunner({
  activeRuns, defaultDownloadExtensions: DEFAULT_DOWNLOAD_EXTENSIONS, defaultSubtitleExtensions: DEFAULT_SUBTITLE_EXTENSIONS,
  formatError, getConfiguredTimezone: appConfig.getConfiguredTimezone,
  getTaskById: id => taskStore.getTaskById(id), loadTasks: () => taskStore.loadTasks(),
  updateTaskLastRunAt: (...a) => taskStore.updateTaskLastRunAt(...a),
  createRunRecord: runStore.createRunRecord, updateRunRecord: runStore.updateRunRecord,
  appendRunLog: runStore.appendRunLog, broadcastRunSnapshot: runEvents.broadcastRunSnapshot,
  broadcastRunPatch: runEvents.broadcastRunPatch, startMaintenanceJobs: maintenance.startMaintenanceJobs,
});

taskStore = createTaskStore({ db, scheduleTask: taskRunner.scheduleTask, stopScheduledTask: taskRunner.stopScheduledTask });
taskStore.loadTasks().forEach(taskRunner.scheduleTask);

server.on('upgrade', runEvents.handleWebSocketUpgrade);
```

- [ ] **Step 5: 添加 safeParseJsonArray 到 validators.js**

```javascript
export function safeParseJsonArray(value) {
  try { const p = JSON.parse(value || '[]'); return Array.isArray(p) ? p : []; } catch { return []; }
}
```

- [ ] **Step 6: 提交**

```bash
git add -A
git commit -m "feat: run store, WebSocket real-time logs, and maintenance service"
```

---

## Task 6: API 路由 — 任务 CRUD、运行记录、文件管理

**Files:**
- Create: `server/routes/tasks.routes.js`
- Create: `server/routes/runs.routes.js`
- Create: `server/routes/files.routes.js`
- Create: `server/services/fileManager.js`
- Modify: `server/routes/index.js`

- [ ] **Step 1: 创建 server/services/fileManager.js**

复用 strm-manager 的文件管理器模式，从任务 targetPath 自动聚合根目录:

```javascript
import fs from 'node:fs';
import path from 'node:path';
import { hashValue } from '../utils/id.js';
import { isSafePathPart } from '../utils/paths.js';
import { sanitizeText } from '../utils/validators.js';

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
```

- [ ] **Step 2: 创建 server/routes/tasks.routes.js**

```javascript
import { Router } from 'express';

export function createTasksRouter(deps) {
  const { requireAuth, loadTasks, getTaskById, normalizeTaskPayload, createTaskRecord, updateTaskRecord, removeTaskRecord, scheduleTask, stopScheduledTask, startTaskRun, loadRunsByTask, activeRuns } = deps;
  const router = Router();

  router.get('/', requireAuth(), (_req, res) => {
    try { res.json(loadTasks()); } catch (e) { res.status(500).json({ error: String(e.message) }); }
  });

  router.post('/', requireAuth(), async (req, res) => {
    try {
      const { errors, task } = await normalizeTaskPayload(req.body);
      if (errors.length) return res.status(400).json({ errors });
      const id = createTaskRecord(task);
      const created = getTaskById(id);
      scheduleTask(created);
      res.status(201).json(created);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  router.put('/:id', requireAuth(), async (req, res) => {
    try {
      const existing = getTaskById(req.params.id);
      if (!existing) return res.status(404).json({ error: '任务不存在。' });
      const { errors, task } = await normalizeTaskPayload(req.body, existing);
      if (errors.length) return res.status(400).json({ errors });
      stopScheduledTask(existing.id);
      updateTaskRecord(req.params.id, task);
      const updated = getTaskById(req.params.id);
      scheduleTask(updated);
      res.json(updated);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  router.delete('/:id', requireAuth(), (req, res) => {
    try {
      const existing = getTaskById(req.params.id);
      if (!existing) return res.status(404).json({ error: '任务不存在。' });
      stopScheduledTask(existing.id);
      removeTaskRecord(req.params.id);
      res.status(204).end();
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  router.post('/:id/trigger', requireAuth(), async (req, res) => {
    try {
      const run = await startTaskRun(req.params.id, 'manual');
      res.status(201).json(run);
    } catch (e) { res.status(e.status || 500).json({ code: e.code, error: e.message }); }
  });

  router.get('/:id/runs', requireAuth(), (req, res) => {
    try { res.json(loadRunsByTask(req.params.id)); } catch (e) { res.status(500).json({ error: e.message }); }
  });

  return router;
}
```

- [ ] **Step 3: 创建 server/routes/runs.routes.js**

```javascript
import { Router } from 'express';

export function createRunsRouter(deps) {
  const { requireAuth, loadRuns, getRunById, deleteRunRecords } = deps;
  const router = Router();

  router.get('/', requireAuth(), (_req, res) => {
    try { res.json(loadRuns()); } catch (e) { res.status(500).json({ error: e.message }); }
  });

  router.get('/:id', requireAuth(), (req, res) => {
    try {
      const run = getRunById(req.params.id);
      if (!run) return res.status(404).json({ error: '记录不存在。' });
      res.json(run);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  router.delete('/:id', requireAuth(), (req, res) => {
    try { deleteRunRecords([req.params.id]); res.status(204).end(); }
    catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });

  router.post('/bulk-delete', requireAuth(), (req, res) => {
    try { const count = deleteRunRecords(req.body?.ids || []); res.json({ deletedCount: count }); }
    catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });

  return router;
}
```

- [ ] **Step 4: 创建 server/routes/files.routes.js**

```javascript
import { Router } from 'express';

export function createFilesRouter(deps) {
  const { requireAuth, buildManagedFilesPayload, readStrmContent, deleteEntry, deleteEntries, sanitizeText } = deps;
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
```

- [ ] **Step 5: 更新 routes/index.js 挂载所有路由**

```javascript
import { createAuthRouter } from './auth.routes.js';
import { createConfigRouter } from './config.routes.js';
import { createTasksRouter } from './tasks.routes.js';
import { createRunsRouter } from './runs.routes.js';
import { createFilesRouter } from './files.routes.js';

export function mountApiRoutes(app, ctx) {
  app.get('/api/health', (_req, res) => res.json({ ok: true, runningTasks: Array.from(ctx.activeRuns) }));
  app.use('/api/auth', createAuthRouter({ ... }));
  app.use('/api/config', createConfigRouter({ ... }));
  app.use('/api/tasks', createTasksRouter({ ... }));
  app.use('/api/runs', createRunsRouter({ ... }));
  app.use('/api/files', createFilesRouter({ ... }));
}
```

- [ ] **Step 6: 更新 bootstrap.js 集成 fileManager 和路由**

```javascript
const fileManager = createFileManager({ loadTasks: () => taskStore.loadTasks(), formatError });

mountApiRoutes(app, {
  activeRuns, auth, appConfig, defaultAdminUsername: DEFAULT_ADMIN_USERNAME,
  db, formatError, sanitizeText,
  taskStore, runStore, taskRunner, fileManager,
});
```

- [ ] **Step 7: 提交**

```bash
git add -A
git commit -m "feat: API routes for tasks, runs, and file management"
```

---

## Task 7: 备份恢复系统

**Files:**
- Create: `server/services/backupService.js`
- Create: `server/routes/backup.routes.js`
- Modify: `server/routes/index.js`
- Modify: `server/bootstrap.js`

- [ ] **Step 1: 创建 server/services/backupService.js**

```javascript
import { now } from '../utils/time.js';

export function createBackupService(deps) {
  const { loadTasks, createTaskRecord, normalizeTaskPayload, stopAllScheduledTasks, scheduleTask, cleanupExpiredRuns, getConfiguredTimezone, getAppConfigPayload, normalizeAppConfigPayload, applyAppConfig } = deps;

  function buildBackupPayload() {
    return {
      version: '1.0.0',
      exportedAt: now(),
      appConfig: getAppConfigPayload(),
      tasks: loadTasks().map(t => ({
        id: t.id, name: t.name, sourcePath: t.sourcePath, targetPath: t.targetPath,
        cron: t.cron, maxConcurrency: t.maxConcurrency, downloadExtensions: t.downloadExtensions,
        downloadSubtitles: t.downloadSubtitles, overwriteExisting: t.overwriteExisting,
        enabled: t.enabled, strmFormat: t.strmFormat, customUrlPrefix: t.customUrlPrefix,
      })),
    };
  }

  async function restoreBackupPayload(payload) {
    stopAllScheduledTasks();
    cleanupExpiredRuns();

    const { db } = deps;
    db.transaction(() => {
      db.prepare('DELETE FROM run_logs').run();
      db.prepare('DELETE FROM runs').run();
      db.prepare('DELETE FROM tasks').run();
    })();

    let restoredTasks = 0;
    for (const task of (payload.tasks || [])) {
      const { errors, task: normalized } = await normalizeTaskPayload(task);
      if (!errors.length) {
        createTaskRecord(normalized);
        restoredTasks++;
      }
    }

    if (payload.appConfig) {
      const { errors, config } = normalizeAppConfigPayload(payload.appConfig);
      if (!errors.length) applyAppConfig(config);
    }

    loadTasks().forEach(scheduleTask);
    return { restoredTasks };
  }

  return { buildBackupPayload, restoreBackupPayload };
}
```

- [ ] **Step 2: 创建 server/routes/backup.routes.js**

```javascript
import { Router } from 'express';

export function createBackupRouter(deps) {
  const { requireAuth, upload, buildBackupPayload, restoreBackupPayload, formatError } = deps;
  const router = Router();

  router.get('/export', requireAuth(), (_req, res) => {
    try { res.json(buildBackupPayload()); } catch (e) { res.status(500).json({ error: formatError(e) }); }
  });

  router.post('/import', requireAuth(), upload.single('file'), async (req, res) => {
    try {
      if (!req.file) return res.status(400).json({ error: '请上传备份文件。' });
      const payload = JSON.parse(req.file.buffer.toString('utf8'));
      const result = await restoreBackupPayload(payload);
      res.json(result);
    } catch (e) { res.status(500).json({ error: formatError(e) }); }
  });

  return router;
}
```

- [ ] **Step 3: 安装 multer 并更新 bootstrap.js**

```bash
npm install multer
```

在 bootstrap.js 中:
```javascript
import multer from 'multer';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

const backupService = createBackupService({
  db, loadTasks: () => taskStore.loadTasks(),
  createTaskRecord: taskStore.createTaskRecord, normalizeTaskPayload: taskStore.normalizeTaskPayload,
  stopAllScheduledTasks: taskRunner.stopAllScheduledTasks, scheduleTask: taskRunner.scheduleTask,
  cleanupExpiredRuns: runStore.cleanupExpiredRuns, getConfiguredTimezone: appConfig.getConfiguredTimezone,
  getAppConfigPayload: appConfig.getAppConfigPayload, normalizeAppConfigPayload: appConfig.normalizeAppConfigPayload,
  applyAppConfig: appConfig.applyAppConfig,
});
```

- [ ] **Step 4: 提交**

```bash
git add -A
git commit -m "feat: backup and restore system"
```

---

## Task 8: 前端 — HTML 结构与核心交互

**Files:**
- Create: `public/index.html`
- Create: `public/style.css`
- Create: `public/app.js`

前端采用纯 HTML + CSS + JS，无构建步骤。使用简洁的自定义样式（参考 Craft/Things 3 风格）。

- [ ] **Step 1: 创建 public/index.html**

```html
<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>strmg — STRM 生成器</title>
  <link rel="stylesheet" href="style.css">
</head>
<body>
  <div id="app">
    <!-- 登录页 -->
    <div id="login-page" class="page">
      <div class="login-card">
        <h1>strmg</h1>
        <p class="subtitle">本地 STRM 文件生成器</p>
        <form id="login-form">
          <input type="password" id="login-password" placeholder="管理员密码" required>
          <button type="submit">登录</button>
        </form>
        <form id="setup-form" style="display:none">
          <p>首次使用，请设置管理员密码</p>
          <input type="password" id="setup-password" placeholder="新密码 (至少8位)" required>
          <input type="password" id="setup-confirm" placeholder="确认密码" required>
          <button type="submit">设置密码</button>
        </form>
      </div>
    </div>

    <!-- 主界面 -->
    <div id="main-page" style="display:none">
      <nav id="sidebar">
        <div class="brand">strmg</div>
        <button class="nav-btn active" data-view="tasks">任务管理</button>
        <button class="nav-btn" data-view="runs">运行记录</button>
        <button class="nav-btn" data-view="files">文件管理</button>
        <button class="nav-btn" data-view="settings">系统设置</button>
        <button class="nav-btn" data-view="backup">备份恢复</button>
        <div class="nav-spacer"></div>
        <button class="nav-btn" id="btn-logout">退出登录</button>
      </nav>
      <main id="content">
        <!-- 任务页面 -->
        <div id="view-tasks" class="view"></div>
        <!-- 运行记录页面 -->
        <div id="view-runs" class="view" style="display:none"></div>
        <!-- 文件管理页面 -->
        <div id="view-files" class="view" style="display:none"></div>
        <!-- 设置页面 -->
        <div id="view-settings" class="view" style="display:none"></div>
        <!-- 备份页面 -->
        <div id="view-backup" class="view" style="display:none"></div>
      </main>
    </div>

    <!-- 弹窗 -->
    <div id="modal-overlay" class="modal-overlay" style="display:none">
      <div id="modal-content" class="modal-content"></div>
    </div>
  </div>
  <script src="app.js"></script>
</body>
</html>
```

- [ ] **Step 2: 创建 public/style.css**

```css
:root {
  --bg: #faf8f5;
  --surface: #ffffff;
  --border: #e8e2d9;
  --text: #2c2419;
  --text-secondary: #8a7e6d;
  --primary: #c07a3e;
  --primary-hover: #a8682e;
  --danger: #d94f4f;
  --success: #4caf50;
  --radius: 12px;
  --shadow: 0 1px 3px rgba(0,0,0,0.06);
}

* { margin: 0; padding: 0; box-sizing: border-box; }

body {
  font-family: -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif;
  background: var(--bg);
  color: var(--text);
  line-height: 1.6;
}

/* 登录页 */
.login-card {
  max-width: 360px;
  margin: 20vh auto;
  padding: 40px;
  background: var(--surface);
  border-radius: var(--radius);
  box-shadow: var(--shadow);
  text-align: center;
}
.login-card h1 { font-size: 28px; margin-bottom: 4px; }
.login-card .subtitle { color: var(--text-secondary); margin-bottom: 24px; }
.login-card input {
  width: 100%; padding: 10px 14px; margin-bottom: 12px;
  border: 1px solid var(--border); border-radius: 8px;
  font-size: 14px; outline: none;
}
.login-card input:focus { border-color: var(--primary); }
.login-card button {
  width: 100%; padding: 10px; background: var(--primary); color: white;
  border: none; border-radius: 8px; font-size: 14px; cursor: pointer;
}
.login-card button:hover { background: var(--primary-hover); }

/* 主布局 */
#main-page { display: flex; min-height: 100vh; }

#sidebar {
  width: 220px; background: var(--surface); border-right: 1px solid var(--border);
  padding: 20px 12px; display: flex; flex-direction: column; gap: 4px;
}
.brand { font-size: 20px; font-weight: 700; padding: 8px 12px; margin-bottom: 12px; }
.nav-btn {
  display: block; width: 100%; padding: 8px 12px; text-align: left;
  background: none; border: none; border-radius: 8px;
  font-size: 14px; color: var(--text); cursor: pointer;
}
.nav-btn:hover { background: var(--bg); }
.nav-btn.active { background: var(--primary); color: white; }
.nav-spacer { flex: 1; }

#content { flex: 1; padding: 32px; }

/* 通用组件 */
.btn {
  padding: 8px 16px; border: none; border-radius: 8px;
  font-size: 13px; cursor: pointer; display: inline-flex; align-items: center; gap: 6px;
}
.btn-primary { background: var(--primary); color: white; }
.btn-primary:hover { background: var(--primary-hover); }
.btn-danger { background: var(--danger); color: white; }
.btn-ghost { background: none; color: var(--text); border: 1px solid var(--border); }

.card {
  background: var(--surface); border: 1px solid var(--border);
  border-radius: var(--radius); padding: 20px; margin-bottom: 16px;
  box-shadow: var(--shadow);
}

table { width: 100%; border-collapse: collapse; }
th, td { padding: 10px 12px; text-align: left; border-bottom: 1px solid var(--border); }
th { font-weight: 600; font-size: 13px; color: var(--text-secondary); }

.badge {
  display: inline-block; padding: 2px 8px; border-radius: 10px;
  font-size: 12px; font-weight: 500;
}
.badge-success { background: #e8f5e9; color: #2e7d32; }
.badge-error { background: #fce4ec; color: #c62828; }
.badge-running { background: #fff3e0; color: #e65100; }

/* 弹窗 */
.modal-overlay {
  position: fixed; inset: 0; background: rgba(0,0,0,0.3);
  display: flex; align-items: center; justify-content: center; z-index: 100;
}
.modal-content {
  background: var(--surface); border-radius: var(--radius);
  padding: 24px; max-width: 520px; width: 90%; max-height: 80vh; overflow-y: auto;
}

/* 日志区域 */
.log-area {
  background: #1e1e1e; color: #d4d4d4; padding: 16px;
  border-radius: 8px; font-family: monospace; font-size: 13px;
  max-height: 400px; overflow-y: auto; white-space: pre-wrap;
}

/* 表单 */
.form-group { margin-bottom: 16px; }
.form-group label { display: block; font-size: 13px; font-weight: 600; margin-bottom: 4px; }
.form-group input, .form-group select {
  width: 100%; padding: 8px 12px; border: 1px solid var(--border);
  border-radius: 8px; font-size: 14px; outline: none;
}
.form-group input:focus, .form-group select:focus { border-color: var(--primary); }
.form-actions { display: flex; gap: 8px; justify-content: flex-end; margin-top: 20px; }
```

- [ ] **Step 3: 创建 public/app.js — 认证与路由**

```javascript
const API = '';
let token = localStorage.getItem('strmg.token');

// ===== API 客户端 =====
async function api(path, options = {}) {
  const headers = { ...options.headers };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  if (options.body && !(options.body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(options.body);
  }
  const res = await fetch(`${API}${path}`, { ...options, headers });
  if (res.status === 204) return null;
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || data.errors?.join(', ') || '请求失败');
  return data;
}

// ===== 认证 =====
async function initAuth() {
  const setup = await api('/api/auth/setup-required');
  if (setup.required) {
    showSetupForm();
    return;
  }
  if (token) {
    try {
      await api('/api/auth/me');
      showMain();
      return;
    } catch { token = null; localStorage.removeItem('strmg.token'); }
  }
  showLoginForm();
}

function showLoginForm() {
  document.getElementById('login-page').style.display = '';
  document.getElementById('main-page').style.display = 'none';
  document.getElementById('login-form').style.display = '';
  document.getElementById('setup-form').style.display = 'none';
}

function showSetupForm() {
  document.getElementById('login-page').style.display = '';
  document.getElementById('main-page').style.display = 'none';
  document.getElementById('login-form').style.display = 'none';
  document.getElementById('setup-form').style.display = '';
}

function showMain() {
  document.getElementById('login-page').style.display = 'none';
  document.getElementById('main-page').style.display = 'flex';
  navigateTo('tasks');
}

// 登录表单
document.getElementById('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const res = await api('/api/auth/login', { method: 'POST', body: { password: document.getElementById('login-password').value } });
    token = res.token; localStorage.setItem('strmg.token', token);
    if (res.mustChangePassword) { showSetupForm(); return; }
    showMain();
  } catch (err) { alert(err.message); }
});

// 设置密码表单
document.getElementById('setup-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const pw = document.getElementById('setup-password').value;
  const confirm = document.getElementById('setup-confirm').value;
  if (pw.length < 8) { alert('密码至少8位'); return; }
  if (pw !== confirm) { alert('两次密码不一致'); return; }
  try {
    const res = await api('/api/auth/setup-password', { method: 'POST', body: { newPassword: pw } });
    token = res.token; localStorage.setItem('strmg.token', token);
    showMain();
  } catch (err) { alert(err.message); }
});

// 登出
document.getElementById('btn-logout').addEventListener('click', async () => {
  try { await api('/api/auth/logout', { method: 'POST' }); } catch {}
  token = null; localStorage.removeItem('strmg.token');
  showLoginForm();
});

// ===== 路由 =====
const views = ['tasks', 'runs', 'files', 'settings', 'backup'];

function navigateTo(view) {
  views.forEach(v => {
    document.getElementById(`view-${v}`).style.display = v === view ? '' : 'none';
  });
  document.querySelectorAll('.nav-btn[data-view]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.view === view);
  });
  loadView(view);
}

document.querySelectorAll('.nav-btn[data-view]').forEach(btn => {
  btn.addEventListener('click', () => navigateTo(btn.dataset.view));
});

// ===== 弹窗 =====
function showModal(html) {
  document.getElementById('modal-content').innerHTML = html;
  document.getElementById('modal-overlay').style.display = '';
}
function hideModal() {
  document.getElementById('modal-overlay').style.display = 'none';
}
document.getElementById('modal-overlay').addEventListener('click', (e) => {
  if (e.target === e.currentTarget) hideModal();
});

// ===== 视图加载 =====
async function loadView(view) {
  switch (view) {
    case 'tasks': return loadTasksView();
    case 'runs': return loadRunsView();
    case 'files': return loadFilesView();
    case 'settings': return loadSettingsView();
    case 'backup': return loadBackupView();
  }
}

// 初始化
initAuth();
```

- [ ] **Step 4: 添加任务视图实现到 app.js**

```javascript
// ===== 任务管理 =====
let tasksCache = [];

async function loadTasksView() {
  tasksCache = await api('/api/tasks');
  const container = document.getElementById('view-tasks');
  container.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:20px">
      <h2>任务管理</h2>
      <button class="btn btn-primary" onclick="openTaskForm()">+ 新建任务</button>
    </div>
    <div class="card">
      ${tasksCache.length ? `
        <table>
          <thead><tr><th>名称</th><th>源目录</th><th>目标目录</th><th>Cron</th><th>状态</th><th>操作</th></tr></thead>
          <tbody>${tasksCache.map(t => `
            <tr>
              <td>${esc(t.name)}</td>
              <td><code>${esc(t.sourcePath)}</code></td>
              <td><code>${esc(t.targetPath)}</code></td>
              <td>${t.cron || '-'}</td>
              <td>${t.enabled ? '<span class="badge badge-success">启用</span>' : '<span class="badge badge-error">禁用</span>'}</td>
              <td>
                <button class="btn btn-ghost" onclick="triggerTask('${t.id}')">执行</button>
                <button class="btn btn-ghost" onclick="openTaskForm('${t.id}')">编辑</button>
                <button class="btn btn-danger" onclick="deleteTask('${t.id}')">删除</button>
              </td>
            </tr>
          `).join('')}</tbody>
        </table>
      ` : '<p style="color:var(--text-secondary)">暂无任务，点击右上角新建。</p>'}
    </div>
  `;
}

async function triggerTask(id) {
  try {
    await api(`/api/tasks/${id}/trigger`, { method: 'POST' });
    alert('任务已触发');
  } catch (err) { alert(err.message); }
}

async function deleteTask(id) {
  if (!confirm('确认删除此任务？')) return;
  try {
    await api(`/api/tasks/${id}`, { method: 'DELETE' });
    loadTasksView();
  } catch (err) { alert(err.message); }
}

function openTaskForm(editId) {
  const task = editId ? tasksCache.find(t => t.id === editId) : null;
  showModal(`
    <h3>${task ? '编辑任务' : '新建任务'}</h3>
    <form id="task-form" style="margin-top:16px">
      <div class="form-group"><label>任务名称</label><input name="name" value="${esc(task?.name || '')}" required></div>
      <div class="form-group"><label>源目录 (本地路径)</label><input name="sourcePath" value="${esc(task?.sourcePath || '/')}" required></div>
      <div class="form-group"><label>目标目录 (STRM 输出)</label><input name="targetPath" value="${esc(task?.targetPath || '')}" required></div>
      <div class="form-group"><label>Cron 表达式 (留空则仅手动触发)</label><input name="cron" value="${esc(task?.cron || '')}" placeholder="0 0 2 * * *"></div>
      <div class="form-group"><label>STRM 内容格式</label>
        <select name="strmFormat">
          <option value="relative" ${task?.strmFormat==='relative'?'selected':''}>相对路径</option>
          <option value="absolute" ${task?.strmFormat==='absolute'?'selected':''}>绝对路径</option>
          <option value="fileuri" ${task?.strmFormat==='fileuri'?'selected':''}>file:// URI</option>
          <option value="custom" ${task?.strmFormat==='custom'?'selected':''}>自定义前缀</option>
        </select>
      </div>
      <div class="form-group"><label>自定义 URL 前缀</label><input name="customUrlPrefix" value="${esc(task?.customUrlPrefix || '')}" placeholder="https://nas.local/media"></div>
      <div class="form-group"><label>媒体文件后缀</label><input name="downloadExtensions" value="${esc(task?.downloadExtensions || 'mp4,mkv')}"></div>
      <div class="form-group"><label>最大并发数</label><input name="maxConcurrency" type="number" value="${task?.maxConcurrency || 5}" min="1" max="50"></div>
      <div class="form-group"><label><input type="checkbox" name="downloadSubtitles" ${task?.downloadSubtitles?'checked':''}> 同步字幕文件</label></div>
      <div class="form-group"><label><input type="checkbox" name="overwriteExisting" ${task?.overwriteExisting?'checked':''}> 覆盖已存在的文件</label></div>
      <div class="form-group"><label><input type="checkbox" name="enabled" ${task?.enabled !== false?'checked':''}> 启用</label></div>
      <div class="form-actions">
        <button type="button" class="btn btn-ghost" onclick="hideModal()">取消</button>
        <button type="submit" class="btn btn-primary">${task ? '保存' : '创建'}</button>
      </div>
    </form>
  `);
  document.getElementById('task-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const body = {
      name: fd.get('name'), sourcePath: fd.get('sourcePath'), targetPath: fd.get('targetPath'),
      cron: fd.get('cron'), strmFormat: fd.get('strmFormat'), customUrlPrefix: fd.get('customUrlPrefix'),
      downloadExtensions: fd.get('downloadExtensions'), maxConcurrency: Number(fd.get('maxConcurrency')),
      downloadSubtitles: fd.has('downloadSubtitles'), overwriteExisting: fd.has('overwriteExisting'),
      enabled: fd.has('enabled'),
    };
    try {
      if (task) await api(`/api/tasks/${task.id}`, { method: 'PUT', body });
      else await api('/api/tasks', { method: 'POST', body });
      hideModal(); loadTasksView();
    } catch (err) { alert(err.message); }
  });
}

function esc(s) { const d = document.createElement('div'); d.textContent = s || ''; return d.innerHTML; }
```

- [ ] **Step 5: 添加运行记录视图实现到 app.js**

```javascript
// ===== 运行记录 =====
let runsCache = [];

async function loadRunsView() {
  runsCache = await api('/api/runs');
  const container = document.getElementById('view-runs');
  container.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:20px">
      <h2>运行记录</h2>
    </div>
    <div class="card">
      ${runsCache.length ? `
        <table>
          <thead><tr><th>任务</th><th>触发</th><th>状态</th><th>STRM</th><th>字幕</th><th>开始时间</th><th>操作</th></tr></thead>
          <tbody>${runsCache.map(r => `
            <tr>
              <td>${esc(r.taskName)}</td>
              <td>${r.triggerType === 'manual' ? '手动' : '定时'}</td>
              <td><span class="badge badge-${r.status === 'success' ? 'success' : r.status === 'error' ? 'error' : 'running'}">${r.status}</span></td>
              <td>${r.processedCount}</td>
              <td>${r.subtitleCount}</td>
              <td>${formatTime(r.startedAt)}</td>
              <td>
                <button class="btn btn-ghost" onclick="viewRunLog('${r.id}')">日志</button>
                <button class="btn btn-danger" onclick="deleteRun('${r.id}')">删除</button>
              </td>
            </tr>
          `).join('')}</tbody>
        </table>
      ` : '<p style="color:var(--text-secondary)">暂无运行记录。</p>'}
    </div>
  `;
}

async function viewRunLog(id) {
  const run = runsCache.find(r => r.id === id) || await api(`/api/runs/${id}`);
  showModal(`
    <h3>${esc(run.taskName)} — 运行日志</h3>
    <p style="margin:8px 0"><span class="badge badge-${run.status === 'success' ? 'success' : run.status === 'error' ? 'error' : 'running'}">${run.status}</span> ${esc(run.message)}</p>
    <p>STRM: ${run.processedCount} | 字幕: ${run.subtitleCount} | 跳过: ${run.skippedCount} | 失败: ${run.failureCount}</p>
    <div class="log-area" style="margin-top:12px">${(run.details || []).map(d => esc(d)).join('\n') || '暂无日志'}</div>
    <div class="form-actions"><button class="btn btn-ghost" onclick="hideModal()">关闭</button></div>
  `);
}

async function deleteRun(id) {
  if (!confirm('确认删除此记录？')) return;
  try { await api(`/api/runs/${id}`, { method: 'DELETE' }); loadRunsView(); } catch (err) { alert(err.message); }
}

function formatTime(iso) {
  if (!iso) return '-';
  return new Date(iso).toLocaleString('zh-CN');
}
```

- [ ] **Step 6: 添加文件管理、设置、备份视图**

```javascript
// ===== 文件管理 =====
let fileRoots = [], fileEntries = [], fileRootFilter = '', fileCurrentDir = '';

async function loadFilesView() {
  const payload = await api(`/api/files?rootId=${fileRootFilter}&directory=${fileCurrentDir}`);
  fileRoots = payload.roots; fileEntries = payload.entries;
  fileRootFilter = payload.currentRootId || ''; fileCurrentDir = payload.currentDirectory || '';
  const container = document.getElementById('view-files');
  container.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:20px">
      <h2>文件管理</h2>
      <select onchange="fileRootFilter=this.value;fileCurrentDir='';loadFilesView()">
        ${fileRoots.map(r => `<option value="${r.id}" ${r.id===fileRootFilter?'selected':''}>${esc(r.targetPath)}</option>`).join('')}
      </select>
    </div>
    <div class="card">
      ${payload.parentDirectory !== null ? `<button class="btn btn-ghost" onclick="fileCurrentDir='${payload.parentDirectory||''}';loadFilesView()">📁 ..</button>` : ''}
      ${fileEntries.length ? `
        <table>
          <thead><tr><th>名称</th><th>类型</th><th>大小</th><th>操作</th></tr></thead>
          <tbody>${fileEntries.map(e => `
            <tr>
              <td>${e.type === 'directory' ? '📁' : '📄'} ${esc(e.name)}</td>
              <td>${e.type === 'directory' ? '目录' : '文件'}</td>
              <td>${e.type === 'file' ? formatSize(e.size) : '-'}</td>
              <td>
                ${e.type === 'directory' ? `<button class="btn btn-ghost" onclick="fileCurrentDir='${e.relativePath}';loadFilesView()">打开</button>` : ''}
                ${e.name.endsWith('.strm') ? `<button class="btn btn-ghost" onclick="viewStrm('${e.relativePath}')">查看</button>` : ''}
                <button class="btn btn-danger" onclick="deleteFile('${e.relativePath}')">删除</button>
              </td>
            </tr>
          `).join('')}</tbody>
        </table>
      ` : '<p style="color:var(--text-secondary)">空目录</p>'}
    </div>
  `;
}

async function viewStrm(relPath) {
  const content = await api(`/api/files/content?rootId=${fileRootFilter}&relativePath=${encodeURIComponent(relPath)}`);
  showModal(`
    <h3>${esc(content.name)}</h3>
    <div class="log-area" style="margin-top:12px">${esc(content.content)}</div>
    <div class="form-actions"><button class="btn btn-ghost" onclick="hideModal()">关闭</button></div>
  `);
}

async function deleteFile(relPath) {
  if (!confirm('确认删除？')) return;
  try { await api('/api/files', { method: 'DELETE', body: { rootId: fileRootFilter, relativePath: relPath } }); loadFilesView(); } catch (err) { alert(err.message); }
}

function formatSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / 1048576).toFixed(1) + ' MB';
}

// ===== 系统设置 =====
async function loadSettingsView() {
  const config = await api('/api/config');
  const container = document.getElementById('view-settings');
  container.innerHTML = `
    <h2 style="margin-bottom:20px">系统设置</h2>
    <div class="card">
      <form id="settings-form">
        <div class="form-group"><label>端口</label><input name="port" type="number" value="${config.port}"></div>
        <div class="form-group"><label>日志自动清理</label><select name="logCleanupEnabled"><option value="true" ${config.logCleanupEnabled?'selected':''}>启用</option><option value="false" ${!config.logCleanupEnabled?'selected':''}>禁用</option></select></div>
        <div class="form-group"><label>日志保留天数</label><input name="logRetentionDays" type="number" value="${config.logRetentionDays}"></div>
        <div class="form-group"><label>时区</label><input name="timezone" value="${esc(config.timezone)}"></div>
        <div class="form-actions"><button type="submit" class="btn btn-primary">保存</button></div>
      </form>
    </div>
  `;
  document.getElementById('settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      await api('/api/config', { method: 'PUT', body: {
        port: Number(fd.get('port')), logCleanupEnabled: fd.get('logCleanupEnabled') === 'true',
        logRetentionDays: Number(fd.get('logRetentionDays')), timezone: fd.get('timezone'),
      }});
      alert('保存成功');
    } catch (err) { alert(err.message); }
  });
}

// ===== 备份恢复 =====
function loadBackupView() {
  const container = document.getElementById('view-backup');
  container.innerHTML = `
    <h2 style="margin-bottom:20px">备份恢复</h2>
    <div class="card">
      <h3>导出备份</h3>
      <p style="color:var(--text-secondary);margin:8px 0">导出所有任务和系统配置。</p>
      <button class="btn btn-primary" onclick="exportBackup()">导出</button>
    </div>
    <div class="card">
      <h3>导入备份</h3>
      <p style="color:var(--text-secondary);margin:8px 0">将覆盖当前所有任务和配置。</p>
      <input type="file" id="backup-file" accept=".json">
      <button class="btn btn-primary" style="margin-top:8px" onclick="importBackup()">导入</button>
    </div>
  `;
}

async function exportBackup() {
  try {
    const data = await api('/api/backup/export');
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
    a.download = `strmg-backup-${Date.now()}.json`; a.click(); URL.revokeObjectURL(a.href);
  } catch (err) { alert(err.message); }
}

async function importBackup() {
  const file = document.getElementById('backup-file')?.files[0];
  if (!file) { alert('请选择备份文件'); return; }
  if (!confirm('导入将覆盖所有数据，确认？')) return;
  const fd = new FormData(); fd.append('file', file);
  try {
    const headers = { Authorization: `Bearer ${token}` };
    const res = await fetch('/api/backup/import', { method: 'POST', headers, body: fd });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    alert(`恢复完成: ${data.restoredTasks} 个任务`);
    loadTasksView();
  } catch (err) { alert(err.message); }
}
```

- [ ] **Step 7: 验证前端**

```bash
node server.js &
# 浏览器访问 http://localhost:4200
# 首次应显示设置密码表单
# 设置密码后进入主界面
# 验证各页面切换正常
kill %1
```

- [ ] **Step 8: 提交**

```bash
git add -A
git commit -m "feat: complete frontend with task management, runs, files, settings, and backup"
```

---

## Task 9: Docker 部署

**Files:**
- Create: `Dockerfile`
- Create: `docker-compose.yml`

- [ ] **Step 1: 创建 Dockerfile**

```dockerfile
FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN apk add --no-cache python3 make g++ && npm ci --production
COPY server.js ./
COPY server ./server
COPY public ./public
ENV NODE_ENV=production
ENV PORT=4200
ENV DATABASE_PATH=/app/data/database.sqlite
EXPOSE 4200
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://localhost:4200/api/health || exit 1
CMD ["node", "server.js"]
```

- [ ] **Step 2: 创建 docker-compose.yml**

```yaml
services:
  strmg:
    build: .
    container_name: strmg
    ports:
      - "4200:4200"
    environment:
      - DATABASE_PATH=/app/data/database.sqlite
      - TZ=Asia/Shanghai
    volumes:
      - ./data:/app/data
    restart: unless-stopped
```

- [ ] **Step 3: 提交**

```bash
git add -A
git commit -m "feat: Docker deployment configuration"
```

---

## Task 10: 端到端验证

- [ ] **Step 1: 启动服务并验证完整流程**

```bash
cd /vol1/1000/appdata/strmg
node server.js &
# 1. 浏览器打开 http://localhost:4200
# 2. 设置管理员密码
# 3. 创建任务: 源目录设为一个包含媒体文件的本地目录
# 4. 手动触发任务
# 5. 查看运行记录和日志
# 6. 检查目标目录是否生成了 .strm 文件
# 7. 验证 .strm 内容格式是否正确
# 8. 测试文件管理页面浏览和删除
# 9. 测试备份导出和导入
kill %1
```

- [ ] **Step 2: 最终提交**

```bash
git add -A
git commit -m "chore: final verification and cleanup"
```
