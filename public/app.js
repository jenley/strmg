let token = localStorage.getItem('strmg.token');
let currentView = 'tasks';
let viewStack = [];

// ===== API =====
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
  if (!res.ok) throw new Error(data.error || data.errors?.join(', ') || 'Request failed');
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

// ===== Confirm =====
let confirmResolveFn = null;
function confirm(msg, okText = 'Confirm', okClass = 'btn-danger') {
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

// ===== Utils =====
function esc(s) { const d = document.createElement('div'); d.textContent = s || ''; return d.innerHTML; }
function formatTime(iso) { return iso ? new Date(iso).toLocaleString('zh-CN') : '—'; }
function formatSize(bytes) {
  if (!bytes) return '—';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / 1048576).toFixed(1) + ' MB';
}

// SVG icons
const ICONS = {
  plus: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>',
  check: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
  x: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
  spinner: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/></svg>',
};

function statusIcon(status) {
  if (status === 'success') return `<span style="color:var(--success)">${ICONS.check}</span>`;
  if (status === 'error') return `<span style="color:var(--danger)">${ICONS.x}</span>`;
  return `<span style="color:var(--warn)">${ICONS.spinner}</span>`;
}

// ===== Auth =====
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
  if (pw.length < 8) { toast('Min 8 characters'); return; }
  if (pw !== cf) { toast('Passwords do not match'); return; }
  try {
    const res = await api('/api/auth/setup-password', { method: 'POST', body: { newPassword: pw } });
    token = res.token; localStorage.setItem('strmg.token', token);
    showMain();
  } catch (err) { toast(err.message); }
});

// ===== Navigation =====
const MAIN_VIEWS = ['tasks', 'runs', 'files', 'settings', 'backup'];
const VIEW_TITLES = {
  tasks: 'Tasks', runs: 'Runs', files: 'Files',
  settings: 'Settings', backup: 'Backup',
  'task-edit': 'Edit', 'run-detail': 'Detail',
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
  document.querySelectorAll('.view').forEach(v => v.style.display = 'none');
  const viewEl = document.getElementById(`view-${view}`);
  if (viewEl) viewEl.style.display = '';

  document.getElementById('topbar-title').textContent = VIEW_TITLES[view] || '';
  const backBtn = document.getElementById('topbar-back');
  const actionBtn = document.getElementById('topbar-action');
  backBtn.style.display = viewStack.length ? '' : 'none';
  actionBtn.style.display = 'none';

  const tabView = MAIN_VIEWS.includes(view) ? view : (viewStack[0] || 'tasks');
  document.querySelectorAll('.tab').forEach(t => {
    t.classList.toggle('active', t.dataset.view === tabView);
  });

  loadView(view);
}

document.querySelectorAll('.tab').forEach(tab => {
  tab.addEventListener('click', () => navigateTo(tab.dataset.view));
});

async function loadView(view) {
  switch (view) {
    case 'tasks': return loadTasksView();
    case 'runs': return loadRunsView();
    case 'files': return loadFilesView();
    case 'settings': return loadSettingsView();
    case 'backup': return loadBackupView();
  }
}

// ===== Tasks =====
let tasksCache = [];

async function loadTasksView() {
  const actionBtn = document.getElementById('topbar-action');
  actionBtn.innerHTML = ICONS.plus;
  actionBtn.style.display = '';
  actionBtn.onclick = () => openTaskEdit(null);

  tasksCache = await api('/api/tasks');
  const container = document.getElementById('view-tasks');

  if (!tasksCache.length) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-icon">○</div>
        <div class="empty-state-text">No tasks yet<br>Tap + to create one</div>
      </div>`;
    return;
  }

  container.innerHTML = tasksCache.map(t => `
    <div class="card ${t.enabled ? '' : 'task-disabled'}" onclick="openTaskEdit('${t.id}')">
      <div class="task-card-name">${esc(t.name)}</div>
      <div class="task-card-path">${esc(t.sourcePath)} → ${esc(t.targetPath)}</div>
      <div class="task-card-meta">
        <span class="badge ${t.enabled ? 'badge-on' : 'badge-off'}">${t.enabled ? 'ON' : 'OFF'}</span>
        <span>${t.cron || 'manual'}</span>
        <span>${t.strmFormat}</span>
      </div>
      <div class="task-card-actions" onclick="event.stopPropagation()">
        <button class="btn btn-ghost btn-sm" onclick="triggerTask('${t.id}')">Run</button>
        <button class="btn btn-ghost btn-sm" onclick="openTaskEdit('${t.id}')">Edit</button>
        <button class="btn btn-ghost btn-sm" style="color:var(--danger)" onclick="deleteTask('${t.id}')">Del</button>
      </div>
    </div>
  `).join('');
}

async function triggerTask(id) {
  try {
    await api(`/api/tasks/${id}/trigger`, { method: 'POST' });
    toast('Task started');
    navigateTo('runs');
  } catch (err) { toast(err.message); }
}

async function deleteTask(id) {
  if (!await confirm('Delete this task?')) return;
  try {
    await api(`/api/tasks/${id}`, { method: 'DELETE' });
    toast('Deleted');
    loadTasksView();
  } catch (err) { toast(err.message); }
}

// ===== Task Edit =====
function openTaskEdit(editId) {
  const task = editId ? tasksCache.find(t => t.id === editId) : null;
  const isEdit = !!task;

  const container = document.getElementById('view-task-edit');
  container.innerHTML = `
    <div class="form-page">
      <div class="input-group">
        <label>Name</label>
        <input id="te-name" value="${esc(task?.name || '')}" required>
      </div>
      <div class="input-group">
        <label>Source path</label>
        <input id="te-source" value="${esc(task?.sourcePath || '/')}" required>
      </div>
      <div class="input-group">
        <label>Target path</label>
        <input id="te-target" value="${esc(task?.targetPath || '')}" required>
      </div>
      <div class="input-group">
        <label>STRM format</label>
        <select id="te-format">
          <option value="relative" ${task?.strmFormat==='relative'?'selected':''}>Relative path</option>
          <option value="absolute" ${task?.strmFormat==='absolute'?'selected':''}>Absolute path</option>
          <option value="fileuri" ${task?.strmFormat==='fileuri'?'selected':''}>file:// URI</option>
          <option value="custom" ${task?.strmFormat==='custom'?'selected':''}>Custom prefix</option>
        </select>
      </div>

      <div class="collapse-header" onclick="toggleCollapse(this)">Advanced</div>
      <div class="collapse-body">
        <div class="input-group mt-8">
          <label>Custom URL prefix</label>
          <input id="te-prefix" value="${esc(task?.customUrlPrefix || '')}" placeholder="https://nas.local/media">
        </div>
        <div class="input-group">
          <label>Cron expression</label>
          <input id="te-cron" value="${esc(task?.cron || '')}" placeholder="0 0 2 * * *">
        </div>
        <div class="input-group">
          <label>Media extensions</label>
          <input id="te-ext" value="${esc(task?.downloadExtensions || 'mp4,mkv')}">
        </div>
        <div class="input-group">
          <label>Max concurrency</label>
          <input id="te-conc" type="number" value="${task?.maxConcurrency || 5}" min="1" max="50">
        </div>
        <div style="border:1px solid var(--border);border-radius:var(--radius-sm);overflow:hidden">
          <div class="check-row">
            <input type="checkbox" id="te-subs" ${task?.downloadSubtitles?'checked':''}>
            <label for="te-subs">Copy subtitle files</label>
          </div>
          <div class="check-row">
            <input type="checkbox" id="te-over" ${task?.overwriteExisting?'checked':''}>
            <label for="te-over">Overwrite existing</label>
          </div>
          <div class="check-row">
            <input type="checkbox" id="te-enabled" ${task?.enabled !== false?'checked':''}>
            <label for="te-enabled">Enabled</label>
          </div>
        </div>
      </div>
    </div>

    <div class="form-save-bar">
      <button class="btn btn-primary btn-block" onclick="saveTask('${task?.id || ''}')">${isEdit ? 'Save' : 'Create'}</button>
    </div>
  `;

  document.getElementById('topbar-title').textContent = isEdit ? 'Edit task' : 'New task';
  document.getElementById('topbar-back').style.display = '';
  document.getElementById('topbar-action').style.display = 'none';

  MAIN_VIEWS.forEach(v => { document.getElementById(`view-${v}`).style.display = 'none'; });
  document.getElementById('view-run-detail').style.display = 'none';
  container.style.display = '';
}

function toggleCollapse(header) {
  header.classList.toggle('open');
  header.nextElementSibling.classList.toggle('open');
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
    toast(editId ? 'Saved' : 'Created');
    goBack();
    loadTasksView();
  } catch (err) { toast(err.message); }
}

// ===== Runs =====
let runsCache = [];

async function loadRunsView() {
  document.getElementById('topbar-action').style.display = 'none';

  runsCache = await api('/api/runs');
  const container = document.getElementById('view-runs');

  if (!runsCache.length) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-icon">○</div>
        <div class="empty-state-text">No runs yet</div>
      </div>`;
    return;
  }

  container.innerHTML = runsCache.map(r => `
    <div class="card run-card run-${r.status}" onclick="openRunDetail('${r.id}')">
      <div class="run-card-header">
        <span class="run-card-status">${statusIcon(r.status)}</span>
        <span class="run-card-name">${esc(r.taskName)}</span>
      </div>
      <div class="run-card-time">${r.triggerType === 'manual' ? 'Manual' : 'Scheduled'} · ${formatTime(r.startedAt)}</div>
      <div class="run-card-stats">
        <span>STRM ${r.processedCount}</span>
        <span>Sub ${r.subtitleCount}</span>
        <span>Skip ${r.skippedCount}</span>
        <span>Fail ${r.failureCount}</span>
      </div>
    </div>
  `).join('');
}

async function openRunDetail(id) {
  const run = runsCache.find(r => r.id === id) || await api(`/api/runs/${id}`);

  const container = document.getElementById('view-run-detail');
  container.innerHTML = `
    <div class="detail-section">
      <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px">
        ${statusIcon(run.status)}
        <span style="font-size:16px;font-weight:600">${esc(run.taskName)}</span>
      </div>
      <div class="text-3 text-sm">${run.triggerType === 'manual' ? 'Manual' : 'Scheduled'}</div>
      <div class="text-3 text-sm">${formatTime(run.startedAt)} → ${formatTime(run.completedAt)}</div>
    </div>

    <div class="stats-grid">
      <div class="stat-item">
        <div class="stat-value">${run.processedCount}</div>
        <div class="stat-label">STRM</div>
      </div>
      <div class="stat-item">
        <div class="stat-value">${run.subtitleCount}</div>
        <div class="stat-label">Sub</div>
      </div>
      <div class="stat-item">
        <div class="stat-value">${run.skippedCount}</div>
        <div class="stat-label">Skip</div>
      </div>
      <div class="stat-item">
        <div class="stat-value">${run.failureCount}</div>
        <div class="stat-label">Fail</div>
      </div>
    </div>

    <div class="detail-section">
      <div class="detail-label">Log</div>
      <div class="log-area">${(run.details || []).map(d => esc(d)).join('\n') || 'No logs'}</div>
    </div>

    <div class="mt-12">
      <button class="btn btn-ghost btn-block" style="color:var(--danger)" onclick="deleteRun('${run.id}')">Delete run</button>
    </div>
  `;

  pushView('run-detail');
}

async function deleteRun(id) {
  if (!await confirm('Delete this run?')) return;
  try {
    await api(`/api/runs/${id}`, { method: 'DELETE' });
    toast('Deleted');
    goBack();
    loadRunsView();
  } catch (err) { toast(err.message); }
}

// ===== Files =====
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

  if (fileRoots.length > 1) {
    html += `<div class="file-select">
      <select onchange="fileRootFilter=this.value;fileCurrentDir='';loadFilesView()">
        ${fileRoots.map(r => `<option value="${r.id}" ${r.id===fileRootFilter?'selected':''}>${esc(r.targetPath)}</option>`).join('')}
      </select>
    </div>`;
  }

  if (payload.parentDirectory !== null) {
    html += `<div class="file-breadcrumb">
      <button onclick="fileCurrentDir='${payload.parentDirectory||''}';loadFilesView()">← Back</button>
      ${fileCurrentDir ? `<span class="text-3 text-sm">/ ${esc(fileCurrentDir)}</span>` : ''}
    </div>`;
  }

  if (fileEntries.length) {
    html += '<div class="file-list">';
    for (const e of fileEntries) {
      const icon = e.type === 'directory' ? '📁' : (e.name.endsWith('.strm') ? '◻' : '◻');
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
  } else {
    html += `<div class="empty-state"><div class="empty-state-text">Empty directory</div></div>`;
  }

  container.innerHTML = html;
}

async function viewStrm(relPath) {
  try {
    const content = await api(`/api/files/content?rootId=${encodeURIComponent(fileRootFilter)}&relativePath=${encodeURIComponent(relPath)}`);
    const container = document.getElementById('view-run-detail');
    container.innerHTML = `
      <div class="detail-section">
        <div class="detail-label">File</div>
        <div class="detail-value">${esc(content.name)}</div>
      </div>
      <div class="detail-section">
        <div class="detail-label">Content</div>
        <div class="log-area">${esc(content.content)}</div>
      </div>
      <div class="text-3 text-xs mt-8">${formatTime(content.updatedAt)}</div>
    `;
    pushView('run-detail');
    document.getElementById('topbar-title').textContent = content.name;
  } catch (err) { toast(err.message); }
}

// ===== Settings =====
async function loadSettingsView() {
  document.getElementById('topbar-action').style.display = 'none';

  const config = await api('/api/config');
  const container = document.getElementById('view-settings');

  container.innerHTML = `
    <div class="settings-group">
      <div class="settings-group-title">General</div>
      <div class="settings-list">
        <div class="settings-row">
          <span class="settings-label">Port</span>
          <span class="settings-value">${config.port}</span>
        </div>
        <div class="settings-row">
          <span class="settings-label">Timezone</span>
          <span class="settings-value">${esc(config.timezone)}</span>
        </div>
      </div>
    </div>

    <div class="settings-group">
      <div class="settings-group-title">Logs</div>
      <div class="settings-list">
        <div class="settings-row">
          <span class="settings-label">Auto cleanup</span>
          <input type="checkbox" class="toggle" id="set-cleanup" ${config.logCleanupEnabled ? 'checked' : ''}>
        </div>
        <div class="settings-row">
          <span class="settings-label">Retention</span>
          <span class="settings-value">${config.logRetentionDays} days</span>
        </div>
      </div>
    </div>

    <div class="mt-12">
      <button class="btn btn-primary btn-block" onclick="saveSettings()">Save</button>
    </div>
    <div class="mt-8">
      <button class="btn btn-ghost btn-block" style="color:var(--danger)" onclick="doLogout()">Sign out</button>
    </div>
  `;
}

async function saveSettings() {
  const cleanup = document.getElementById('set-cleanup').checked;
  try {
    await api('/api/config', { method: 'PUT', body: {
      port: 4200, logCleanupEnabled: cleanup,
      logRetentionDays: 30, timezone: 'Asia/Shanghai',
    }});
    toast('Saved');
  } catch (err) { toast(err.message); }
}

async function doLogout() {
  if (!await confirm('Sign out?', 'Sign out', 'btn-primary')) return;
  try { await api('/api/auth/logout', { method: 'POST' }); } catch {}
  token = null; localStorage.removeItem('strmg.token');
  showLoginForm();
}

// ===== Backup =====
function loadBackupView() {
  document.getElementById('topbar-action').style.display = 'none';

  const container = document.getElementById('view-backup');
  container.innerHTML = `
    <div class="backup-card">
      <div class="backup-card-icon">↑</div>
      <div class="backup-card-title">Export</div>
      <div class="backup-card-desc">Export all tasks and config</div>
      <button class="btn btn-primary" onclick="exportBackup()">Export JSON</button>
    </div>

    <div class="backup-card">
      <div class="backup-card-icon">↓</div>
      <div class="backup-card-title">Import</div>
      <div class="backup-card-desc">Overwrites all current data</div>
      <div class="backup-file-input">
        <input type="file" id="backup-file" accept=".json">
      </div>
      <button class="btn btn-primary" onclick="importBackup()">Import</button>
    </div>
  `;
}

async function exportBackup() {
  try {
    const data = await api('/api/backup/export');
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
    a.download = `strmg-backup-${Date.now()}.json`; a.click(); URL.revokeObjectURL(a.href);
    toast('Exported');
  } catch (err) { toast(err.message); }
}

async function importBackup() {
  const file = document.getElementById('backup-file')?.files[0];
  if (!file) { toast('Select a file'); return; }
  if (!await confirm('Import will overwrite all data. Continue?')) return;
  const fd = new FormData(); fd.append('file', file);
  try {
    const headers = { Authorization: `Bearer ${token}` };
    const res = await fetch('/api/backup/import', { method: 'POST', headers, body: fd });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    toast(`Restored ${data.restoredTasks} tasks`);
    navigateTo('tasks');
  } catch (err) { toast(err.message); }
}

// ===== Init =====
initAuth();
