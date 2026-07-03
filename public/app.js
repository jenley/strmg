let token = localStorage.getItem('strmg.token');
let currentView = 'tasks';
let viewStack = [];

// ===== API 客户端 =====
async function api(path, options = {}) {
  const headers = { ...options.headers };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  if (options.body && !(options.body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(options.body);
  }
  const res = await fetch(path, { ...options, headers });
  if (res.status === 204) return null;
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || data.errors?.join(', ') || '请求失败');
  return data;
}

// ===== Toast =====
let toastTimer = null;
function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2000);
}

// ===== 确认对话框 =====
let confirmResolveFn = null;
function confirm(msg, okText = '确认', okClass = 'btn-danger') {
  return new Promise(resolve => {
    document.getElementById('confirm-message').textContent = msg;
    const okBtn = document.getElementById('confirm-ok');
    okBtn.textContent = okText;
    okBtn.className = `btn ${okClass}`;
    document.getElementById('confirm-overlay').style.display = '';
    confirmResolveFn = resolve;
  });
}
function confirmResolve(val) {
  document.getElementById('confirm-overlay').style.display = 'none';
  confirmResolveFn?.(val);
}

// ===== 工具函数 =====
function esc(s) { const d = document.createElement('div'); d.textContent = s || ''; return d.innerHTML; }
function formatTime(iso) { return iso ? new Date(iso).toLocaleString('zh-CN') : '-'; }
function formatSize(bytes) {
  if (!bytes) return '-';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / 1048576).toFixed(1) + ' MB';
}

// ===== 认证 =====
async function initAuth() {
  try {
    const setup = await api('/api/auth/setup-required');
    if (setup.required) { showSetupForm(); return; }
    if (token) {
      try { await api('/api/auth/me'); showMain(); return; }
      catch { token = null; localStorage.removeItem('strmg.token'); }
    }
    showLoginForm();
  } catch { showLoginForm(); }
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

document.getElementById('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const res = await api('/api/auth/login', { method: 'POST', body: { password: document.getElementById('login-password').value } });
    token = res.token; localStorage.setItem('strmg.token', token);
    if (res.mustChangePassword) { showSetupForm(); return; }
    showMain();
  } catch (err) { toast(err.message); }
});

document.getElementById('setup-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const pw = document.getElementById('setup-password').value;
  const cf = document.getElementById('setup-confirm').value;
  if (pw.length < 8) { toast('密码至少8位'); return; }
  if (pw !== cf) { toast('两次密码不一致'); return; }
  try {
    const res = await api('/api/auth/setup-password', { method: 'POST', body: { newPassword: pw } });
    token = res.token; localStorage.setItem('strmg.token', token);
    showMain();
  } catch (err) { toast(err.message); }
});

// ===== 导航 =====
const MAIN_VIEWS = ['tasks', 'runs', 'files', 'settings', 'backup'];
const VIEW_TITLES = {
  tasks: '任务管理', runs: '运行记录', files: '文件管理',
  settings: '系统设置', backup: '备份恢复',
  'task-edit': '任务编辑', 'run-detail': '运行详情',
};

function navigateTo(view) {
  viewStack = [];
  switchView(view);
}

function pushView(view) {
  viewStack.push(currentView);
  switchView(view);
}

function goBack() {
  const prev = viewStack.pop();
  if (prev) switchView(prev);
}

function switchView(view) {
  currentView = view;

  // 隐藏所有 view
  document.querySelectorAll('.view').forEach(v => v.style.display = 'none');

  // 显示当前 view
  const viewEl = document.getElementById(`view-${view}`);
  if (viewEl) viewEl.style.display = '';

  // 更新顶栏
  document.getElementById('topbar-title').textContent = VIEW_TITLES[view] || '';
  const backBtn = document.getElementById('topbar-back');
  const actionBtn = document.getElementById('topbar-action');
  backBtn.style.display = viewStack.length ? '' : 'none';
  actionBtn.style.display = 'none';

  // 更新 tab 高亮
  const tabView = MAIN_VIEWS.includes(view) ? view : (viewStack[0] || 'tasks');
  document.querySelectorAll('.tab').forEach(t => {
    t.classList.toggle('active', t.dataset.view === tabView);
  });

  // 加载视图数据
  loadView(view);
}

// Tab 点击
document.querySelectorAll('.tab').forEach(tab => {
  tab.addEventListener('click', () => navigateTo(tab.dataset.view));
});

// ===== 加载视图 =====
async function loadView(view) {
  switch (view) {
    case 'tasks': return loadTasksView();
    case 'runs': return loadRunsView();
    case 'files': return loadFilesView();
    case 'settings': return loadSettingsView();
    case 'backup': return loadBackupView();
  }
}

// ===== 任务列表 =====
let tasksCache = [];

async function loadTasksView() {
  const actionBtn = document.getElementById('topbar-action');
  actionBtn.textContent = '+';
  actionBtn.style.display = '';
  actionBtn.onclick = () => openTaskEdit(null);

  tasksCache = await api('/api/tasks');
  const container = document.getElementById('view-tasks');

  if (!tasksCache.length) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-icon">📋</div>
        <div class="empty-state-text">暂无任务<br>点击右上角 + 新建</div>
      </div>`;
    return;
  }

  container.innerHTML = tasksCache.map(t => `
    <div class="card ${t.enabled ? '' : 'task-disabled'}" onclick="openTaskEdit('${t.id}')">
      <div class="task-card-name">${esc(t.name)}</div>
      <div class="task-card-path">
        <code>${esc(t.sourcePath)}</code> → <code>${esc(t.targetPath)}</code>
      </div>
      <div class="task-card-meta">
        <span class="badge ${t.enabled ? 'badge-on' : 'badge-off'}">${t.enabled ? '启用' : '禁用'}</span>
        ${t.cron ? `<span>${t.cron}</span>` : '<span>仅手动</span>'}
        <span>${t.strmFormat}</span>
      </div>
      <div class="task-card-actions" onclick="event.stopPropagation()">
        <button class="btn btn-ghost btn-sm" onclick="triggerTask('${t.id}')">执行</button>
        <button class="btn btn-ghost btn-sm" onclick="openTaskEdit('${t.id}')">编辑</button>
        <button class="btn btn-ghost btn-sm" style="color:var(--danger)" onclick="deleteTask('${t.id}')">删除</button>
      </div>
    </div>
  `).join('');
}

async function triggerTask(id) {
  try {
    await api(`/api/tasks/${id}/trigger`, { method: 'POST' });
    toast('任务已触发');
    navigateTo('runs');
  } catch (err) { toast(err.message); }
}

async function deleteTask(id) {
  if (!await confirm('确认删除此任务？')) return;
  try {
    await api(`/api/tasks/${id}`, { method: 'DELETE' });
    toast('已删除');
    loadTasksView();
  } catch (err) { toast(err.message); }
}

// ===== 任务编辑 =====
function openTaskEdit(editId) {
  const task = editId ? tasksCache.find(t => t.id === editId) : null;
  const isEdit = !!task;

  const container = document.getElementById('view-task-edit');
  container.innerHTML = `
    <div class="form-page">
      <div class="input-group">
        <label class="detail-label">任务名称</label>
        <input id="te-name" value="${esc(task?.name || '')}" required>
      </div>
      <div class="input-group">
        <label class="detail-label">源目录</label>
        <input id="te-source" value="${esc(task?.sourcePath || '/')}" required>
      </div>
      <div class="input-group">
        <label class="detail-label">目标目录</label>
        <input id="te-target" value="${esc(task?.targetPath || '')}" required>
      </div>
      <div class="input-group">
        <label class="detail-label">STRM 内容格式</label>
        <select id="te-format">
          <option value="relative" ${task?.strmFormat==='relative'?'selected':''}>相对路径</option>
          <option value="absolute" ${task?.strmFormat==='absolute'?'selected':''}>绝对路径</option>
          <option value="fileuri" ${task?.strmFormat==='fileuri'?'selected':''}>file:// URI</option>
          <option value="custom" ${task?.strmFormat==='custom'?'selected':''}>自定义前缀</option>
        </select>
      </div>

      <div class="collapse-header" onclick="toggleCollapse(this)">高级选项</div>
      <div class="collapse-body">
        <div class="input-group mt-12">
          <label class="detail-label">自定义 URL 前缀</label>
          <input id="te-prefix" value="${esc(task?.customUrlPrefix || '')}" placeholder="https://nas.local/media">
        </div>
        <div class="input-group">
          <label class="detail-label">Cron 表达式 (留空仅手动)</label>
          <input id="te-cron" value="${esc(task?.cron || '')}" placeholder="0 0 2 * * *">
        </div>
        <div class="input-group">
          <label class="detail-label">媒体文件后缀</label>
          <input id="te-ext" value="${esc(task?.downloadExtensions || 'mp4,mkv')}">
        </div>
        <div class="input-group">
          <label class="detail-label">最大并发数</label>
          <input id="te-conc" type="number" value="${task?.maxConcurrency || 5}" min="1" max="50">
        </div>
        <div style="border:1px solid var(--border);border-radius:var(--radius);overflow:hidden">
          <div class="check-row">
            <input type="checkbox" id="te-subs" ${task?.downloadSubtitles?'checked':''}>
            <label for="te-subs">同步字幕文件</label>
          </div>
          <div class="check-row">
            <input type="checkbox" id="te-over" ${task?.overwriteExisting?'checked':''}>
            <label for="te-over">覆盖已存在的文件</label>
          </div>
          <div class="check-row">
            <input type="checkbox" id="te-enabled" ${task?.enabled !== false?'checked':''}>
            <label for="te-enabled">启用任务</label>
          </div>
        </div>
      </div>
    </div>

    <div class="form-save-bar">
      <button class="btn btn-primary btn-block" onclick="saveTask('${task?.id || ''}')">${isEdit ? '保存修改' : '创建任务'}</button>
    </div>
  `;

  document.getElementById('topbar-title').textContent = isEdit ? '编辑任务' : '新建任务';
  document.getElementById('topbar-back').style.display = '';
  document.getElementById('topbar-action').style.display = 'none';

  // 隐藏其他 view，显示编辑 view
  MAIN_VIEWS.forEach(v => { document.getElementById(`view-${v}`).style.display = 'none'; });
  document.getElementById('view-run-detail').style.display = 'none';
  container.style.display = '';
}

function toggleCollapse(header) {
  header.classList.toggle('open');
  const body = header.nextElementSibling;
  body.classList.toggle('open');
}

async function saveTask(editId) {
  const body = {
    name: document.getElementById('te-name').value,
    sourcePath: document.getElementById('te-source').value,
    targetPath: document.getElementById('te-target').value,
    strmFormat: document.getElementById('te-format').value,
    customUrlPrefix: document.getElementById('te-prefix').value,
    cron: document.getElementById('te-cron').value,
    downloadExtensions: document.getElementById('te-ext').value,
    maxConcurrency: Number(document.getElementById('te-conc').value),
    downloadSubtitles: document.getElementById('te-subs').checked,
    overwriteExisting: document.getElementById('te-over').checked,
    enabled: document.getElementById('te-enabled').checked,
  };

  try {
    if (editId) await api(`/api/tasks/${editId}`, { method: 'PUT', body });
    else await api('/api/tasks', { method: 'POST', body });
    toast(editId ? '已保存' : '已创建');
    goBack();
    loadTasksView();
  } catch (err) { toast(err.message); }
}

// ===== 运行记录 =====
let runsCache = [];

async function loadRunsView() {
  document.getElementById('topbar-action').style.display = 'none';

  runsCache = await api('/api/runs');
  const container = document.getElementById('view-runs');

  if (!runsCache.length) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-icon">▶️</div>
        <div class="empty-state-text">暂无运行记录</div>
      </div>`;
    return;
  }

  container.innerHTML = runsCache.map(r => {
    const icon = r.status === 'success' ? '✓' : r.status === 'error' ? '✗' : '◌';
    return `
    <div class="card run-card run-${r.status}" onclick="openRunDetail('${r.id}')">
      <div class="run-card-header">
        <span class="run-card-status">${icon}</span>
        <span class="run-card-name">${esc(r.taskName)}</span>
      </div>
      <div class="run-card-time">${r.triggerType === 'manual' ? '手动' : '定时'} · ${formatTime(r.startedAt)}</div>
      <div class="run-card-stats">
        <span>STRM: ${r.processedCount}</span>
        <span>字幕: ${r.subtitleCount}</span>
        <span>跳过: ${r.skippedCount}</span>
        <span>失败: ${r.failureCount}</span>
      </div>
      <div class="run-card-message">${esc(r.message)}</div>
    </div>
  `}).join('');
}

async function openRunDetail(id) {
  const run = runsCache.find(r => r.id === id) || await api(`/api/runs/${id}`);
  const icon = run.status === 'success' ? '✓' : run.status === 'error' ? '✗' : '◌';

  const container = document.getElementById('view-run-detail');
  container.innerHTML = `
    <div class="detail-section">
      <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px">
        <span style="font-size:24px">${icon}</span>
        <span style="font-size:18px;font-weight:600">${esc(run.taskName)}</span>
      </div>
      <div class="text-sub text-sm">${run.triggerType === 'manual' ? '手动触发' : '定时触发'}</div>
      <div class="text-sub text-sm">${formatTime(run.startedAt)} → ${formatTime(run.completedAt)}</div>
    </div>

    <div class="stats-grid">
      <div class="stat-item">
        <div class="stat-value">${run.processedCount}</div>
        <div class="stat-label">STRM</div>
      </div>
      <div class="stat-item">
        <div class="stat-value">${run.subtitleCount}</div>
        <div class="stat-label">字幕</div>
      </div>
      <div class="stat-item">
        <div class="stat-value">${run.skippedCount}</div>
        <div class="stat-label">跳过</div>
      </div>
      <div class="stat-item">
        <div class="stat-value">${run.failureCount}</div>
        <div class="stat-label">失败</div>
      </div>
    </div>

    <div class="detail-section">
      <div class="detail-label">执行日志</div>
      <div class="log-area">${(run.details || []).map(d => esc(d)).join('\n') || '暂无日志'}</div>
    </div>

    <div class="mt-12">
      <button class="btn btn-ghost btn-block" style="color:var(--danger)" onclick="deleteRun('${run.id}')">删除此记录</button>
    </div>
  `;

  pushView('run-detail');
}

async function deleteRun(id) {
  if (!await confirm('确认删除此记录？')) return;
  try {
    await api(`/api/runs/${id}`, { method: 'DELETE' });
    toast('已删除');
    goBack();
    loadRunsView();
  } catch (err) { toast(err.message); }
}

// ===== 文件管理 =====
let fileRoots = [], fileEntries = [], fileRootFilter = '', fileCurrentDir = '';

async function loadFilesView() {
  document.getElementById('topbar-action').style.display = 'none';

  const payload = await api(`/api/files?rootId=${encodeURIComponent(fileRootFilter)}&directory=${encodeURIComponent(fileCurrentDir)}`);
  fileRoots = payload.roots;
  fileEntries = payload.entries;
  fileRootFilter = payload.currentRootId || '';
  fileCurrentDir = payload.currentDirectory || '';

  const container = document.getElementById('view-files');
  let html = '';

  // 目录选择
  if (fileRoots.length > 1) {
    html += `<div class="file-select">
      <select onchange="fileRootFilter=this.value;fileCurrentDir='';loadFilesView()">
        ${fileRoots.map(r => `<option value="${r.id}" ${r.id===fileRootFilter?'selected':''}>${esc(r.targetPath)}</option>`).join('')}
      </select>
    </div>`;
  }

  // 面包屑
  if (payload.parentDirectory !== null) {
    html += `<div class="file-breadcrumb">
      <button onclick="fileCurrentDir='${payload.parentDirectory||''}';loadFilesView()">‹ 返回上级</button>
      ${fileCurrentDir ? `<span class="text-sub text-sm">/ ${esc(fileCurrentDir)}</span>` : ''}
    </div>`;
  }

  // 文件列表
  if (fileEntries.length) {
    html += '<div class="file-list">';
    for (const e of fileEntries) {
      const icon = e.type === 'directory' ? '📁' : (e.name.endsWith('.strm') ? '📄' : '📎');
      const clickAction = e.type === 'directory'
        ? `onclick="fileCurrentDir='${e.relativePath}';loadFilesView()"`
        : (e.name.endsWith('.strm') ? `onclick="viewStrm('${e.relativePath}')"` : '');
      html += `
        <div class="file-row" ${clickAction}>
          <span class="file-icon">${icon}</span>
          <span class="file-name">${esc(e.name)}</span>
          <span class="file-size">${e.type === 'file' ? formatSize(e.size) : ''}</span>
        </div>`;
    }
    html += '</div>';

    // 批量删除
    html += `<button class="btn btn-ghost btn-block btn-sm" style="color:var(--danger)" onclick="deleteAllFiles()">清空目录</button>`;
  } else {
    html += `
      <div class="empty-state">
        <div class="empty-state-icon">📁</div>
        <div class="empty-state-text">空目录</div>
      </div>`;
  }

  container.innerHTML = html;
}

async function viewStrm(relPath) {
  try {
    const content = await api(`/api/files/content?rootId=${encodeURIComponent(fileRootFilter)}&relativePath=${encodeURIComponent(relPath)}`);
    const container = document.getElementById('view-run-detail');
    container.innerHTML = `
      <div class="detail-section">
        <div class="detail-label">文件名</div>
        <div class="detail-value">${esc(content.name)}</div>
      </div>
      <div class="detail-section">
        <div class="detail-label">STRM 内容</div>
        <div class="log-area">${esc(content.content)}</div>
      </div>
      <div class="text-sub text-sm mt-12">更新于 ${formatTime(content.updatedAt)}</div>
    `;
    pushView('run-detail');
    document.getElementById('topbar-title').textContent = content.name;
  } catch (err) { toast(err.message); }
}

async function deleteAllFiles() {
  if (!await confirm('确认清空当前目录？')) return;
  try {
    const paths = fileEntries.map(e => e.relativePath);
    await api('/api/files/bulk-delete', { method: 'POST', body: { rootId: fileRootFilter, relativePaths: paths } });
    toast('已清空');
    loadFilesView();
  } catch (err) { toast(err.message); }
}

// ===== 系统设置 =====
async function loadSettingsView() {
  document.getElementById('topbar-action').style.display = 'none';

  const config = await api('/api/config');
  const container = document.getElementById('view-settings');

  container.innerHTML = `
    <div class="settings-group">
      <div class="settings-group-title">基本设置</div>
      <div class="settings-list">
        <div class="settings-row">
          <span class="settings-label">端口</span>
          <span class="settings-value">${config.port}</span>
        </div>
        <div class="settings-row">
          <span class="settings-label">时区</span>
          <span class="settings-value">${esc(config.timezone)}</span>
        </div>
      </div>
    </div>

    <div class="settings-group">
      <div class="settings-group-title">日志管理</div>
      <div class="settings-list">
        <div class="settings-row">
          <span class="settings-label">自动清理</span>
          <input type="checkbox" class="toggle" id="set-cleanup" ${config.logCleanupEnabled ? 'checked' : ''}>
        </div>
        <div class="settings-row">
          <span class="settings-label">保留天数</span>
          <span class="settings-value">${config.logRetentionDays}</span>
        </div>
      </div>
    </div>

    <div class="settings-group">
      <div class="settings-group-title">编辑设置</div>
      <div class="settings-list">
        <div class="settings-row" onclick="editSetting('port', ${config.port})" style="cursor:pointer">
          <span class="settings-label">修改端口</span>
          <span class="settings-value">›</span>
        </div>
        <div class="settings-row" onclick="editSetting('timezone', '${esc(config.timezone)}')" style="cursor:pointer">
          <span class="settings-label">修改时区</span>
          <span class="settings-value">›</span>
        </div>
        <div class="settings-row" onclick="editSetting('retention', ${config.logRetentionDays})" style="cursor:pointer">
          <span class="settings-label">修改保留天数</span>
          <span class="settings-value">›</span>
        </div>
      </div>
    </div>

    <div class="mt-12">
      <button class="btn btn-primary btn-block" onclick="saveSettings()">保存设置</button>
    </div>

    <div class="mt-12">
      <button class="btn btn-ghost btn-block" style="color:var(--danger)" onclick="doLogout()">退出登录</button>
    </div>
  `;
}

async function editSetting(field, current) {
  // 简单的 prompt 式编辑
  const labels = { port: '端口', timezone: '时区', retention: '保留天数' };
  const val = prompt(`${labels[field]}:`, current);
  if (val === null) return;

  // 更新显示
  if (field === 'port') {
    document.querySelector('#view-settings .settings-list:first-of-type .settings-row:first-child .settings-value').textContent = val;
  }
}

async function saveSettings() {
  const cleanup = document.getElementById('set-cleanup').checked;
  try {
    await api('/api/config', { method: 'PUT', body: {
      port: Number(document.querySelector('#view-settings .settings-value')?.textContent || 4200),
      logCleanupEnabled: cleanup,
      logRetentionDays: 30,
      timezone: 'Asia/Shanghai',
    }});
    toast('已保存');
  } catch (err) { toast(err.message); }
}

async function doLogout() {
  if (!await confirm('确认退出登录？', '退出', 'btn-primary')) return;
  try { await api('/api/auth/logout', { method: 'POST' }); } catch {}
  token = null; localStorage.removeItem('strmg.token');
  showLoginForm();
}

// ===== 备份恢复 =====
function loadBackupView() {
  document.getElementById('topbar-action').style.display = 'none';

  const container = document.getElementById('view-backup');
  container.innerHTML = `
    <div class="backup-card">
      <div class="backup-card-icon">📦</div>
      <div class="backup-card-title">导出备份</div>
      <div class="backup-card-desc">导出所有任务和系统配置</div>
      <button class="btn btn-primary" onclick="exportBackup()">导出 JSON</button>
    </div>

    <div class="backup-card">
      <div class="backup-card-icon">📥</div>
      <div class="backup-card-title">导入备份</div>
      <div class="backup-card-desc">将覆盖当前所有数据</div>
      <div class="backup-file-input">
        <input type="file" id="backup-file" accept=".json">
      </div>
      <button class="btn btn-primary" onclick="importBackup()">导入</button>
    </div>
  `;
}

async function exportBackup() {
  try {
    const data = await api('/api/backup/export');
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
    a.download = `strmg-backup-${Date.now()}.json`; a.click(); URL.revokeObjectURL(a.href);
    toast('已导出');
  } catch (err) { toast(err.message); }
}

async function importBackup() {
  const file = document.getElementById('backup-file')?.files[0];
  if (!file) { toast('请选择备份文件'); return; }
  if (!await confirm('导入将覆盖所有数据，确认？')) return;
  const fd = new FormData(); fd.append('file', file);
  try {
    const headers = { Authorization: `Bearer ${token}` };
    const res = await fetch('/api/backup/import', { method: 'POST', headers, body: fd });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    toast(`已恢复 ${data.restoredTasks} 个任务`);
    navigateTo('tasks');
  } catch (err) { toast(err.message); }
}

// ===== 初始化 =====
initAuth();
