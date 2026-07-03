let token = localStorage.getItem('strmg.token');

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
  } catch (err) { alert(err.message); }
});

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

function esc(s) { const d = document.createElement('div'); d.textContent = s || ''; return d.innerHTML; }
function formatTime(iso) { return iso ? new Date(iso).toLocaleString('zh-CN') : '-'; }
function formatSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / 1048576).toFixed(1) + ' MB';
}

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
          <thead><tr><th>名称</th><th>源目录</th><th>目标目录</th><th>Cron</th><th>STRM格式</th><th>状态</th><th>操作</th></tr></thead>
          <tbody>${tasksCache.map(t => `
            <tr>
              <td>${esc(t.name)}</td>
              <td><code>${esc(t.sourcePath)}</code></td>
              <td><code>${esc(t.targetPath)}</code></td>
              <td>${t.cron || '-'}</td>
              <td>${t.strmFormat}</td>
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
    navigateTo('runs');
  } catch (err) { alert(err.message); }
}

async function deleteTask(id) {
  if (!confirm('确认删除此任务？')) return;
  try { await api(`/api/tasks/${id}`, { method: 'DELETE' }); loadTasksView(); } catch (err) { alert(err.message); }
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

// ===== 文件管理 =====
let fileRoots = [], fileEntries = [], fileRootFilter = '', fileCurrentDir = '';

async function loadFilesView() {
  const payload = await api(`/api/files?rootId=${encodeURIComponent(fileRootFilter)}&directory=${encodeURIComponent(fileCurrentDir)}`);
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
  const content = await api(`/api/files/content?rootId=${encodeURIComponent(fileRootFilter)}&relativePath=${encodeURIComponent(relPath)}`);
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

// ===== 系统设置 =====
async function loadSettingsView() {
  const config = await api('/api/config');
  const container = document.getElementById('view-settings');
  container.innerHTML = `
    <h2 style="margin-bottom:20px">系统设置</h2>
    <div class="card">
      <form id="settings-form">
        <div class="form-group"><label>端口 (需重启生效)</label><input name="port" type="number" value="${config.port}"></div>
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
    navigateTo('tasks');
  } catch (err) { alert(err.message); }
}

// 初始化
initAuth();
