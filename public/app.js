let token = localStorage.getItem('strmg.token');
let currentView = 'tasks';
let viewStack = [];
let wsConnection = null;
let wsReconnectDelay = 3000;
let fileChangeLog = [];  // 最近的文件变更记录

// ===== WebSocket 文件变更监听 =====
function connectFileChangeWS() {
  if (wsConnection) return;
  const wsToken = token;
  if (!wsToken) return;

  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${protocol}//${location.host}/ws/runs?token=${wsToken}`);

  ws.onopen = () => {
    wsReconnectDelay = 3000;  // 重置退避
    try {
      ws.send(JSON.stringify({ type: 'subscribeFileChanges' }));
    } catch {
      ws.close();
    }
  };

  ws.onmessage = (event) => {
    try {
      const data = JSON.parse(event.data);
      if (data.type === 'runCompleted') {
        handleRunCompleted(data);
      } else if (data.type === 'runStarted') {
        toast(`任务开始: ${data.data?.taskName || ''}`);
      }
    } catch {}
  };

  ws.onclose = () => {
    wsConnection = null;
    // 指数退避重连 (3s → 6s → 12s → ... → 60s)
    setTimeout(connectFileChangeWS, wsReconnectDelay);
    wsReconnectDelay = Math.min(wsReconnectDelay * 2, 60000);
  };

  ws.onerror = () => {
    wsConnection = null;
  };

  wsConnection = ws;
}

let fileChangeRefreshTimer = null;

function handleRunCompleted(data) {
  const d = data.data || {};
  const msg = `完成: 生成 ${d.processed || 0}, 字幕 ${d.subtitle || 0}, 跳过 ${d.skipped || 0}, 失败 ${d.failure || 0}`;
  toast(msg);

  markViewDirty('runs');
  markViewDirty('tasks');
  if (currentView === 'runs') {
    loadRunsView();
  }
}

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
  let data;
  try { data = await res.json(); } catch { throw new Error(`HTTP ${res.status}`); }
  if (res.status === 401) {
    token = null; localStorage.removeItem('strmg.token');
    showLoginForm();
    throw new Error('登录已过期');
  }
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

// ===== Confirm =====
let confirmResolveFn = null;
let confirmTriggerEl = null;

function confirm(msg, okText = '确认', okClass = 'btn-danger') {
  return new Promise(resolve => {
    // 如果已有待处理的 confirm, 先拒绝它
    if (confirmResolveFn) confirmResolveFn(false);
    confirmTriggerEl = document.activeElement;
    document.getElementById('confirm-message').textContent = msg;
    const okBtn = document.getElementById('confirm-ok');
    okBtn.textContent = okText;
    okBtn.className = `btn ${okClass}`;
    document.getElementById('confirm-overlay').style.display = '';
    confirmResolveFn = resolve;
    // 焦点陷阱: 将焦点移到确认按钮
    okBtn.focus();

    // 键盘事件: Esc 关闭, Tab 循环
    document.getElementById('confirm-overlay').addEventListener('keydown', confirmKeydown);
  });
}

function confirmKeydown(e) {
  if (e.key === 'Escape') {
    e.preventDefault();
    confirmResolve(false);
    return;
  }
  if (e.key === 'Tab') {
    const btns = document.querySelectorAll('#confirm-overlay .btn');
    const first = btns[0], last = btns[btns.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }
}

function confirmResolve(val) {
  document.getElementById('confirm-overlay').style.display = 'none';
  document.getElementById('confirm-overlay').removeEventListener('keydown', confirmKeydown);
  confirmResolveFn?.(val);
  confirmResolveFn = null;
  // 返回焦点到触发元素
  if (confirmTriggerEl) { confirmTriggerEl.focus(); confirmTriggerEl = null; }
}

// ===== Utils =====
function esc(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function escJs(s) { return String(s || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\r/g, '\\r'); }
function formatTime(iso) { return iso ? new Date(iso).toLocaleString('zh-CN') : '—'; }
function formatSize(bytes) {
  if (!bytes) return '—';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / 1048576).toFixed(1) + ' MB';
}

const ICONS = {
  plus: '<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>',
  check: '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
  x: '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
  spinner: '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/></svg>',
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

async function showMain() {
  document.getElementById('login-page').style.display = 'none';
  document.getElementById('main-page').style.display = 'flex';
  // 启动时加载一次配置，缓存到内存
  try {
    const config = await api('/api/config');
    runsMaxHistory = config.maxRunHistory || 20;
  } catch {}
  navigateTo('tasks');
  connectFileChangeWS();
}

document.getElementById('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const res = await api('/api/auth/login', { method: 'POST', body: { password: document.getElementById('login-password').value } });
    token = res.token; localStorage.setItem('strmg.token', token);
    showMain();
  } catch (err) { toast(err.message); }
});

document.getElementById('setup-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const pw = document.getElementById('setup-password').value;
  const cf = document.getElementById('setup-confirm').value;
  if (pw.length < 8) { toast('密码至少 8 位'); return; }
  if (pw !== cf) { toast('两次密码不一致'); return; }
  try {
    const res = await api('/api/auth/setup-password', { method: 'POST', body: { newPassword: pw } });
    token = res.token; localStorage.setItem('strmg.token', token);
    showMain();
  } catch (err) { toast(err.message); }
});

// ===== Navigation =====
const MAIN_VIEWS = ['tasks', 'runs', 'logs', 'settings'];
const VIEW_TITLES = {
  tasks: '任务管理', runs: '运行记录', logs: '容器日志',
  settings: '系统设置',
  'task-edit': '编辑任务', 'run-detail': '运行详情',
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

// 预缓存所有视图元素，避免每次 switchView 都 querySelectorAll
const VIEW_ELEMENTS = document.querySelectorAll('.view');

function switchView(view) {
  currentView = view;
  VIEW_ELEMENTS.forEach(v => { v.style.display = 'none'; v.setAttribute('aria-hidden', 'true'); });
  const viewEl = document.getElementById(`view-${view}`);
  if (viewEl) { viewEl.style.display = ''; viewEl.setAttribute('aria-hidden', 'false'); }

  document.getElementById('topbar-title').textContent = VIEW_TITLES[view] || '';
  const backBtn = document.getElementById('topbar-back');
  const actionBtn = document.getElementById('topbar-action');
  backBtn.style.display = viewStack.length ? '' : 'none';
  actionBtn.style.display = 'none';

  const tabView = MAIN_VIEWS.includes(view) ? view : (viewStack[0] || 'tasks');
  document.querySelectorAll('.tab').forEach(t => {
    const isActive = t.dataset.view === tabView;
    t.classList.toggle('active', isActive);
    t.setAttribute('aria-selected', isActive);
    t.setAttribute('tabindex', isActive ? '0' : '-1');
  });

  // 将焦点移到新面板，让键盘用户可以直接操作内容
  if (viewEl && MAIN_VIEWS.includes(view)) {
    viewEl.setAttribute('tabindex', '-1');
    viewEl.focus({ preventScroll: true });
  }

  loadView(view);
}

document.querySelectorAll('.tab').forEach(tab => {
  tab.addEventListener('click', () => navigateTo(tab.dataset.view));
});

// 标签数据缓存: 记录已加载的视图，避免重复请求
const viewLoaded = { tasks: false, runs: false, logs: false, settings: false };
const viewDirty = { tasks: true, runs: true, logs: true, settings: true };

function markViewDirty(view) {
  if (view) viewDirty[view] = true;
}

async function loadView(view) {
  // 设置页每次都刷新 (需要最新配置)
  if (view === 'settings') return loadSettingsView();

  // tasks 页每次都要设置按钮
  if (view === 'tasks') {
    setupTasksAction();
    if (!viewLoaded[view] || viewDirty[view]) {
      viewLoaded[view] = true;
      viewDirty[view] = false;
      return loadTasksView();
    }
    return;
  }

  // 其他页: 首次访问或数据已过期才加载
  if (!viewLoaded[view] || viewDirty[view]) {
    viewLoaded[view] = true;
    viewDirty[view] = false;
    switch (view) {
      case 'runs': return loadRunsView();
      case 'logs': return loadLogsView();
    }
  }
}

// ===== Tasks =====
let tasksCache = [];

function setupTasksAction() {
  const actionBtn = document.getElementById('topbar-action');
  actionBtn.innerHTML = ICONS.plus;
  actionBtn.setAttribute('aria-label', '新建任务');
  actionBtn.style.display = '';
  actionBtn.onclick = () => openTaskEdit(null);
}

async function loadTasksView() {
  setupTasksAction();
  tasksCache = await api('/api/tasks');
  const container = document.getElementById('view-tasks');

  if (!tasksCache.length) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-icon">○</div>
        <div class="empty-state-text">暂无任务<br>点击右上角 + 创建</div>
      </div>`;
    return;
  }

  container.innerHTML = tasksCache.map(t => `
    <button class="card ${t.enabled ? '' : 'task-disabled'}" onclick="openTaskEdit('${t.id}')">
      <div class="task-card-name">${esc(t.name)}</div>
      <div class="task-card-path">${esc(t.sourcePath)} → ${esc(t.targetPath)}</div>
      <div class="task-card-meta">
        <span class="badge ${t.enabled ? 'badge-on' : 'badge-off'}">${t.enabled ? '启用' : '禁用'}</span>
        ${t.watchEnabled ? '<span class="badge badge-watch">监控中</span>' : ''}
        <span>${cronToLabel(t.cron)}</span>
        <span>${t.strmFormat}</span>
      </div>
      <div class="task-card-actions" onclick="event.stopPropagation()">
        <button class="btn btn-ghost btn-sm" aria-label="执行任务 ${esc(t.name)}" onclick="triggerTask('${t.id}')">执行</button>
        <button class="btn btn-ghost btn-sm" aria-label="编辑任务 ${esc(t.name)}" onclick="openTaskEdit('${t.id}')">编辑</button>
        <button class="btn btn-ghost btn-sm" aria-label="复制任务 ${esc(t.name)}" onclick="copyTask('${t.id}')">复制</button>
        <button class="btn btn-ghost btn-sm btn-text-danger" aria-label="删除任务 ${esc(t.name)}" onclick="deleteTask('${t.id}')">删除</button>
      </div>
    </button>
  `).join('');
}

async function triggerTask(id) {
  try {
    await api(`/api/tasks/${id}/trigger`, { method: 'POST' });
    toast('任务已触发');
    markViewDirty('runs');
    navigateTo('runs');
  } catch (err) { toast(err.message); }
}

async function deleteTask(id) {
  if (!await confirm('确认删除此任务？')) return;
  try {
    await api(`/api/tasks/${id}`, { method: 'DELETE' });
    toast('已删除');
    markViewDirty('tasks');
    loadTasksView();
  } catch (err) { toast(err.message); }
}

function copyTask(id) {
  const task = tasksCache.find(t => String(t.id) === String(id));
  if (!task) return;
  // Pre-fill form with copied task data, but no editId (creates new task)
  openTaskEdit(null, task);
}

// ===== Task Edit =====
const CRON_PRESETS = [
  { label: '仅手动执行', value: '' },
  { label: '每小时', value: '0 * * * *' },
  { label: '每天凌晨 2 点', value: '0 2 * * *' },
  { label: '每周一凌晨 2 点', value: '0 2 * * 1' },
  { label: '每月 1 号凌晨 2 点', value: '0 2 1 * *' },
  { label: '自定义 Cron...', value: '__custom__' },
];

// 预计算 cron → label 的 Map，避免每次线性搜索
const CRON_LABEL_MAP = new Map(
  CRON_PRESETS.filter(p => p.value !== '__custom__').map(p => [p.value, p.label])
);

function cronToLabel(cron) {
  if (!cron) return '仅手动';
  return CRON_LABEL_MAP.get(cron) || cron;
}

const EXT_PRESETS = [
  { label: '常见视频 (mp4, mkv, avi)', value: 'mp4,mkv,avi' },
  { label: '全部视频 (mp4, mkv, avi, ts, rmvb, wmv, flv, mov)', value: 'mp4,mkv,avi,ts,rmvb,wmv,flv,mov' },
  { label: '视频 + 音频', value: 'mp4,mkv,flac,mp3,wav' },
  { label: '自定义...', value: '__custom__' },
];

const FORMAT_OPTIONS = [
  { value: 'relative', label: '相对路径', desc: 'movie.mkv — 适合 STRM 和媒体在同一目录' },
  { value: 'absolute', label: '绝对路径', desc: '/media/m.mkv — 适合固定路径的本地播放' },
  { value: 'fileuri', label: 'file:// URI', desc: 'file:///m.mkv — 标准 URI 格式' },
  { value: 'custom', label: '自定义前缀', desc: '自动拼接 URL 前缀 + 相对路径' },
];

function openTaskEdit(editId, copyFrom) {
  const task = editId ? tasksCache.find(t => String(t.id) === String(editId)) : (copyFrom || null);
  const isEdit = !!editId;

  // 智能默认: cron 和 ext 从预设中匹配
  const cronPreset = CRON_PRESETS.find(p => p.value === task?.cron)?.value || (task?.cron ? '__custom__' : '');
  const extPreset = EXT_PRESETS.find(p => p.value === task?.downloadExtensions)?.value || (task?.downloadExtensions ? '__custom__' : '');

  const container = document.getElementById('view-task-edit');
  container.innerHTML = `
    <div class="form-page">
      <div class="input-group">
        <label>任务名称</label>
        <input id="te-name" value="${esc(task?.name || '')}" placeholder="留空将自动生成">
      </div>

      <div class="input-group">
        <label>源目录</label>
        <div class="input-with-btn">
          <input id="te-source" value="${esc(task?.sourcePath || '/')}" placeholder="/path/to/media">
          <button class="btn btn-ghost btn-sm" onclick="togglePathBrowser('source')" aria-label="浏览目录">浏览</button>
        </div>
        <div id="path-browser-source" style="display:none"></div>
      </div>

      <div class="input-group">
        <label>目标目录</label>
        <div class="input-with-btn">
          <input id="te-target" value="${esc(task?.targetPath || '')}" placeholder="/path/to/strm/output">
          <button class="btn btn-ghost btn-sm" onclick="togglePathBrowser('target')" aria-label="浏览目录">浏览</button>
        </div>
        <div id="path-browser-target" style="display:none"></div>
      </div>

      <div class="input-group">
        <label>STRM 内容格式</label>
        <select id="te-format" onchange="updateFormatDesc()">
          ${FORMAT_OPTIONS.map(o => `<option value="${o.value}" ${task?.strmFormat===o.value?'selected':''}>${o.label}</option>`).join('')}
        </select>
        <div id="te-format-desc" class="option-desc">${FORMAT_OPTIONS.find(o => o.value === (task?.strmFormat || 'relative'))?.desc || ''}</div>
      </div>

      <div class="input-group">
        <label>定时频率</label>
        <select id="te-cron-preset" onchange="onCronPresetChange()">
          ${CRON_PRESETS.map(p => `<option value="${p.value}" ${cronPreset===p.value?'selected':''}>${p.label}</option>`).join('')}
        </select>
        <div id="te-cron-custom-wrap" style="display:${cronPreset==='__custom__'?'block':'none'}" class="mt-8">
          <input id="te-cron" value="${esc(task?.cron || '')}" placeholder="0 0 2 * * *">
        </div>
      </div>

      <div class="input-group">
        <label>媒体文件类型</label>
        <select id="te-ext-preset" onchange="onExtPresetChange()">
          ${EXT_PRESETS.map(p => `<option value="${p.value}" ${extPreset===p.value?'selected':''}>${p.label}</option>`).join('')}
        </select>
        <div id="te-ext-custom-wrap" style="display:${extPreset==='__custom__'?'block':'none'}" class="mt-8">
          <input id="te-ext" value="${esc(task?.downloadExtensions || '')}" placeholder="mp4,mkv,avi">
        </div>
      </div>

      <div class="input-group">
        <div class="input-with-btn">
          <button class="btn btn-ghost btn-block" onclick="runPreview()" id="btn-preview">扫描预览</button>
        </div>
        <div id="preview-result"></div>
      </div>

      <button class="collapse-header" onclick="toggleCollapse(this)" aria-expanded="false">高级选项</button>
      <div class="collapse-body">
        <div class="input-group mt-8">
          <label>自定义 URL 前缀</label>
          <input id="te-prefix" value="${esc(task?.customUrlPrefix || '')}" placeholder="https://nas.local/media">
        </div>
        <div class="input-group">
          <label>最大并发数</label>
          <input id="te-conc" type="number" value="${task?.maxConcurrency || 5}" min="1" max="50">
        </div>
        <div style="border:1px solid var(--border);border-radius:var(--radius-sm);overflow:hidden">
          <div class="check-row">
            <input type="checkbox" id="te-subs" ${task?.downloadSubtitles?'checked':''}>
            <label for="te-subs">同步字幕文件</label>
          </div>
          <div class="check-row">
            <input type="checkbox" id="te-orphan" ${task?.deleteOrphaned?'checked':''}>
            <label for="te-orphan">清理孤立文件（源文件已删除时同步删除 .strm 和字幕）</label>
          </div>
          <div class="check-row">
            <input type="checkbox" id="te-watch" ${task?.watchEnabled?'checked':''} onchange="toggleWatchHint()">
            <label for="te-watch">实时监控（文件新增/删除时立即同步）</label>
          </div>
          <div id="watch-hint" class="check-hint" style="display:${task?.watchEnabled?'block':'none'}">
            <div class="hint-title">CloudDrive2 Webhook 配置</div>
            <div class="hint-desc">在 CloudDrive2 配置文件中添加以下内容：</div>
            <div style="position:relative">
              <button class="btn btn-ghost btn-sm" style="position:absolute;right:8px;top:8px;z-index:1" onclick="copyWebhookBody()">复制</button>
              <pre class="hint-code" id="webhook-body-template">[file_system_watcher]
url = "${location.origin}/api/webhook/clouddrive2"
method = "POST"
enabled = true
body = '''
{
    "event_category": "{event_category}",
    "event_name": "{event_name}",
    "event_time": "{event_time}",
    "send_time": "{send_time}",
    "data": [
        {
            "action": "{action}",
            "is_dir": "{is_dir}",
            "source_file": "{source_file}",
            "destination_file": "{destination_file}"
        }
    ]
}
'''</pre>
            </div>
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
      <button class="btn btn-primary btn-block" onclick="saveTask(${isEdit ? task.id : 'null'})">${isEdit ? '保存' : '创建'}</button>
    </div>
  `;

  MAIN_VIEWS.forEach(v => { document.getElementById(`view-${v}`).style.display = 'none'; });
  document.getElementById('view-run-detail').style.display = 'none';
  container.style.display = '';

  viewStack.push(currentView);
  currentView = 'task-edit';
  const title = isEdit ? '编辑任务' : (copyFrom ? '复制任务' : '新建任务');
  document.getElementById('topbar-title').textContent = title;
  document.getElementById('topbar-back').style.display = '';
  document.getElementById('topbar-action').style.display = 'none';
}

function updateFormatDesc() {
  const val = document.getElementById('te-format').value;
  const desc = FORMAT_OPTIONS.find(o => o.value === val)?.desc || '';
  document.getElementById('te-format-desc').textContent = desc;
}

function onCronPresetChange() {
  const val = document.getElementById('te-cron-preset').value;
  document.getElementById('te-cron-custom-wrap').style.display = val === '__custom__' ? 'block' : 'none';
}

function onExtPresetChange() {
  const val = document.getElementById('te-ext-preset').value;
  document.getElementById('te-ext-custom-wrap').style.display = val === '__custom__' ? 'block' : 'none';
}

// ===== 路径浏览器 =====
let pathBrowserState = { source: null, target: null };

async function togglePathBrowser(field) {
  const wrap = document.getElementById(`path-browser-${field}`);
  if (wrap.style.display !== 'none') {
    wrap.style.display = 'none';
    pathBrowserState[field] = null;
    return;
  }
  wrap.style.display = '';
  const currentPath = document.getElementById(field === 'source' ? 'te-source' : 'te-target').value || '/';
  await loadPathBrowser(field, currentPath);
}

async function loadPathBrowser(field, browsePath) {
  const wrap = document.getElementById(`path-browser-${field}`);
  wrap.innerHTML = '<div class="path-browser-loading">加载中（网络目录可能较慢）...</div>';

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    const res = await fetch(`/api/browse?path=${encodeURIComponent(browsePath)}`, {
      headers: { 'Authorization': `Bearer ${token}` },
      signal: controller.signal,
    });
    clearTimeout(timeout);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    pathBrowserState[field] = data;

    let html = '<div class="path-browser">';
    html += `<div class="path-browser-breadcrumb">`;
    if (data.parent) {
      html += `<button onclick="loadPathBrowser('${field}', '${escJs(data.parent)}')">← 返回上级</button>`;
    }
    html += `<span>${esc(data.path)}</span>`;
    html += `<button onclick="selectPath('${field}', '${escJs(data.path)}')" style="margin-left:auto">使用此路径</button>`;
    html += '</div>';

    if (data.directories.length) {
      for (const dir of data.directories) {
        html += `<button class="path-browser-item" onclick="selectPath('${field}', '${escJs(dir.path)}')">
          <span class="path-browser-item-icon">📁</span>
          <span>${esc(dir.name)}</span>
        </button>`;
      }
    } else {
      html += '<div class="path-browser-empty">无子目录</div>';
    }
    html += '</div>';
    wrap.innerHTML = html;
  } catch (err) {
    if (err.name === 'AbortError') {
      wrap.innerHTML = `<div class="path-browser-empty">加载超时，网络目录可能较慢。请直接输入路径。</div>`;
    } else {
      wrap.innerHTML = `<div class="path-browser-empty">加载失败: ${esc(err.message)}</div>`;
    }
  }
}

function selectPath(field, selectedPath) {
  const inputId = field === 'source' ? 'te-source' : 'te-target';
  document.getElementById(inputId).value = selectedPath;

  // 智能默认: 选好源目录后建议目标目录
  if (field === 'source' && !document.getElementById('te-target').value) {
    const dirName = selectedPath.split('/').filter(Boolean).pop() || 'strm';
    document.getElementById('te-target').value = `/strm/${dirName}`;
  }

  // 智能默认: 任务名称
  if (!document.getElementById('te-name').value) {
    const dirName = selectedPath.split('/').filter(Boolean).pop() || '';
    if (dirName) document.getElementById('te-name').value = `${dirName} 同步`;
  }

  // 进入子目录继续浏览
  loadPathBrowser(field, selectedPath);
}

// ===== 扫描预览 =====
async function runPreview() {
  const sourcePath = document.getElementById('te-source').value;
  if (!sourcePath) { toast('请先填写源目录'); return; }

  const formatVal = document.getElementById('te-format').value;
  const extPreset = document.getElementById('te-ext-preset').value;
  const extensions = extPreset === '__custom__'
    ? (document.getElementById('te-ext')?.value || 'mp4,mkv')
    : extPreset;

  const btn = document.getElementById('btn-preview');
  btn.textContent = '扫描中...';
  btn.disabled = true;

  try {
    const data = await api('/api/preview', {
      method: 'POST',
      body: {
        sourcePath,
        extensions,
        strmFormat: formatVal,
        customUrlPrefix: document.getElementById('te-prefix')?.value || '',
      },
    });

    let html = '<div class="preview-panel">';
    html += `<div class="preview-header"><span>扫描结果</span></div>`;
    html += `<div class="preview-stats">
      <span>媒体文件: <strong>${data.fileCount}</strong></span>
      <span>字幕文件: <strong>${data.subtitleCount}</strong></span>
    </div>`;

    if (data.files.length) {
      html += '<div class="preview-file-list">';
      for (const f of data.files) {
        html += `<div class="preview-file">
          <div class="preview-file-name">${esc(f.name)}</div>
          <div class="preview-file-strm">→ ${esc(f.strmContent)}</div>
        </div>`;
      }
      html += '</div>';
      if (data.truncated) {
        html += `<div class="preview-more">还有更多文件未显示...</div>`;
      }
    } else {
      html += '<div class="preview-empty">未找到匹配的媒体文件</div>';
    }

    html += '</div>';
    document.getElementById('preview-result').innerHTML = html;
  } catch (err) {
    toast(err.message);
  } finally {
    btn.textContent = '扫描预览';
    btn.disabled = false;
  }
}

function toggleCollapse(header) {
  header.classList.toggle('open');
  header.nextElementSibling.classList.toggle('open');
  header.setAttribute('aria-expanded', header.classList.contains('open'));
}

function toggleWatchHint() {
  const checked = document.getElementById('te-watch').checked;
  document.getElementById('watch-hint').style.display = checked ? 'block' : 'none';
}

function copyWebhookBody() {
  const text = document.getElementById('webhook-body-template').textContent;
  navigator.clipboard.writeText(text).then(() => {
    toast('已复制 Body 模板');
  }).catch(() => {
    toast('复制失败，请手动复制');
  });
}

let savingTask = false;
async function saveTask(editId) {
  if (savingTask) return;

  // 验证必填项
  const sourcePath = document.getElementById('te-source').value.trim();
  const targetPath = document.getElementById('te-target').value.trim();
  if (!sourcePath) { toast('请填写源目录'); return; }
  if (!targetPath) { toast('请填写目标目录'); return; }

  savingTask = true;
  editId = editId ? String(editId) : '';
  const cronPreset = document.getElementById('te-cron-preset').value;
  const cronValue = cronPreset === '__custom__' ? (document.getElementById('te-cron')?.value || '') : cronPreset;

  const extPreset = document.getElementById('te-ext-preset').value;
  const extValue = extPreset === '__custom__' ? (document.getElementById('te-ext')?.value || 'mp4,mkv') : extPreset;

  const body = {
    name: document.getElementById('te-name').value.trim(),
    sourcePath,
    targetPath,
    strmFormat: document.getElementById('te-format').value,
    customUrlPrefix: document.getElementById('te-prefix').value,
    cron: cronValue,
    downloadExtensions: extValue,
    maxConcurrency: Number(document.getElementById('te-conc').value),
    downloadSubtitles: document.getElementById('te-subs').checked,
    deleteOrphaned: document.getElementById('te-orphan').checked,
    watchEnabled: document.getElementById('te-watch').checked,
    overwriteExisting: document.getElementById('te-over').checked,
    enabled: document.getElementById('te-enabled').checked,
  };
  try {
    if (editId) await api(`/api/tasks/${editId}`, { method: 'PUT', body });
    else await api('/api/tasks', { method: 'POST', body });
    toast(editId ? '已保存' : '已创建');
    markViewDirty('tasks');
    goBack();
  } catch (err) { toast(err.message); } finally { savingTask = false; }
}

// ===== Runs =====
let runsCache = [];
let runsTotal = 0;
let runsLoaded = 0;
let runsMaxHistory = 20;
const RUNS_PAGE_SIZE = 20;

async function loadRunsView() {
  document.getElementById('topbar-action').style.display = 'none';
  runsCache = [];
  runsLoaded = 0;
  await loadMoreRuns(true);
}

async function loadMoreRuns(isFirstPage) {
  const data = await api(`/api/runs?limit=${RUNS_PAGE_SIZE}&offset=${runsLoaded}`);
  runsTotal = data.total;

  if (isFirstPage) {
    runsCache = data.items;
  } else {
    runsCache = [...runsCache, ...data.items];
  }
  runsLoaded = runsCache.length;

  renderRunsList(data.hasMore);
}

function renderRunsList(hasMore) {
  const container = document.getElementById('view-runs');
  const hasRuns = runsTotal > 0;

  // 清空按钮 + 保留条数设置
  let headerHtml = '';
  if (hasRuns) {
    const historyOptions = MAX_HISTORY_OPTIONS.map(o =>
      `<option value="${o.value}" ${runsMaxHistory === o.value ? 'selected' : ''}>${o.label}</option>`).join('');
    headerHtml = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;gap:8px;flex-wrap:wrap">
        <span class="text-3 text-sm">共 ${runsTotal} 条</span>
        <div style="display:flex;align-items:center;gap:6px">
          <span class="text-3 text-sm">保留最近</span>
          <select class="settings-value-select" style="font-size:12px;padding:2px 4px" onchange="changeMaxHistory(+this.value)">
            ${historyOptions}
          </select>
        </div>
        <button class="btn btn-ghost btn-sm btn-text-danger" onclick="clearAllRuns()">清空全部</button>
      </div>`;
  }

  // 文件变更日志 (仅首页显示)
  let changeLogHtml = '';
  if (fileChangeLog.length > 0 && runsLoaded <= RUNS_PAGE_SIZE) {
    const recent = fileChangeLog.slice(-10).reverse();
    changeLogHtml = `
      <div class="card change-log-card">
        <div class="change-log-title">最近文件变更</div>
        ${recent.map(c => `<div class="change-log-entry">${c.time} ${esc(c.message)}</div>`).join('')}
      </div>`;
  }

  if (!hasRuns && !fileChangeLog.length) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-icon">○</div>
        <div class="empty-state-text">暂无运行记录</div>
      </div>`;
    return;
  }

  // 加载更多按钮
  const loadMoreHtml = hasMore
    ? `<div style="text-align:center;margin-top:12px">
        <button class="btn btn-ghost btn-sm" onclick="loadMoreRuns(false)">加载更多 (${runsLoaded}/${runsTotal})</button>
      </div>`
    : (runsTotal > RUNS_PAGE_SIZE ? `<div class="text-3 text-sm" style="text-align:center;margin-top:12px">已加载全部 ${runsTotal} 条</div>` : '');

  container.innerHTML = headerHtml + changeLogHtml + runsCache.map(r => `
    <button class="card run-card run-${r.status}" onclick="openRunDetail('${r.id}')">
      <div class="run-card-header">
        <span class="run-card-status">${statusIcon(r.status)}</span>
        <span class="run-card-name">${esc(r.taskName)}</span>
      </div>
      <div class="run-card-time">${r.triggerType === 'manual' ? '手动触发' : '定时触发'} · ${formatTime(r.startedAt)}</div>
      <div class="run-card-stats">
        <span>STRM ${r.processedCount}</span>
        <span>字幕 ${r.subtitleCount}</span>
        <span>跳过 ${r.skippedCount}</span>
        <span>失败 ${r.failureCount}</span>
        ${r.duplicateCount > 0 ? `<span style="color:var(--warn)">重复 ${r.duplicateCount}</span>` : ''}
      </div>
    </button>
  `).join('') + loadMoreHtml;
}

async function openRunDetail(id) {
  // runsCache 只有当前页数据, 直接从 API 获取
  const run = await api(`/api/runs/${id}`);

  const container = document.getElementById('view-run-detail');
  container.innerHTML = `
    <div class="detail-section">
      <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px">
        ${statusIcon(run.status)}
        <span style="font-size:16px;font-weight:700">${esc(run.taskName)}</span>
      </div>
      <div class="text-3 text-sm">${run.triggerType === 'manual' ? '手动触发' : '定时触发'}</div>
      <div class="text-3 text-sm">${formatTime(run.startedAt)} → ${formatTime(run.completedAt)}</div>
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
      ${run.duplicateCount > 0 ? `<div class="stat-item"><div class="stat-value" style="color:var(--warn)">${run.duplicateCount}</div><div class="stat-label">重复</div></div>` : ''}
    </div>

    <div class="detail-section">
      <div class="detail-label">执行日志</div>
      <div class="log-area">${(run.details || []).map(d => esc(d)).join('\n') || '暂无日志'}</div>
    </div>

    <div class="mt-12">
      <button class="btn btn-ghost btn-block btn-text-danger" onclick="deleteRun('${run.id}')">删除此记录</button>
    </div>
  `;

  pushView('run-detail');
}

async function deleteRun(id) {
  if (!await confirm('确认删除此记录？')) return;
  try {
    await api(`/api/runs/${id}`, { method: 'DELETE' });
    toast('已删除');
    markViewDirty('runs');
    goBack();
    loadRunsView();
  } catch (err) { toast(err.message); }
}

async function clearAllRuns() {
  if (!await confirm('确认清空所有运行记录？运行中的任务不受影响。')) return;
  try {
    const result = await api('/api/runs/clear', { method: 'POST' });
    toast(`已清空 ${result.deletedCount} 条记录`);
    runsCache = []; runsLoaded = 0; runsTotal = 0;
    loadRunsView();
  } catch (err) { toast(err.message); }
}

async function changeMaxHistory(value) {
  try {
    const config = await api('/api/config');
    await api('/api/config', { method: 'PUT', body: { ...config, maxRunHistory: value } });
    runsMaxHistory = value;
    toast(`已设置保留最近 ${value} 条`);
  } catch (err) { toast(err.message); }
}

// ===== Container Logs =====
let logDates = [];
let logDate = '';
let logLines = 500;
let logLevel = '';

async function loadLogsView() {
  document.getElementById('topbar-action').style.display = 'none';
  try {
    logDates = await api('/api/container/dates');
    if (logDates.length && !logDate) logDate = logDates[0];
  } catch { logDates = []; }
  await loadLogContent();
}

async function loadLogContent() {
  const container = document.getElementById('view-logs');
  if (!logDate) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-icon">○</div>
        <div class="empty-state-text">暂无日志文件</div>
      </div>`;
    return;
  }

  container.innerHTML = '<div class="loading"><div class="spinner"></div></div>';
  try {
    const data = await api(`/api/container?date=${logDate}&lines=${logLines}&level=${logLevel}`);
    const lines = data.lines || [];

    const dateOptions = logDates.map(d =>
      `<option value="${d}" ${d === logDate ? 'selected' : ''}>${d}</option>`).join('');

    const lineOptions = [200, 500, 1000, 2000, 5000].map(n =>
      `<option value="${n}" ${n === logLines ? 'selected' : ''}>${n} 行</option>`).join('');

    const levelOptions = ['', 'error', 'warn', 'info'].map(l =>
      `<option value="${l}" ${l === logLevel ? 'selected' : ''}>${l || '全部'}</option>`).join('');

    container.innerHTML = `
      <div class="card" style="margin-bottom:12px">
        <div class="logs-controls">
          <select id="log-date" class="settings-value-select" onchange="logDate=this.value;loadLogContent()">
            ${dateOptions}
          </select>
          <select id="log-lines" class="settings-value-select" onchange="logLines=+this.value;loadLogContent()">
            ${lineOptions}
          </select>
          <select id="log-level" class="settings-value-select" onchange="logLevel=this.value;loadLogContent()">
            ${levelOptions}
          </select>
          <button class="btn btn-ghost btn-sm" onclick="loadLogContent()">刷新</button>
          <button class="btn btn-ghost btn-sm btn-text-danger" onclick="clearLog()">清空</button>
        </div>
      </div>
      ${lines.length ? `
        <div class="card">
          <div class="log-area" style="max-height:60vh;overflow:auto;font-size:12px;line-height:1.6">
            ${lines.map(l => esc(l)).join('\n')}
          </div>
        </div>
        <div class="text-3 text-sm" style="text-align:center;margin-top:8px">
          共 ${data.total} 条，显示最后 ${lines.length} 条
        </div>
      ` : `
        <div class="empty-state">
          <div class="empty-state-text">该日期无日志</div>
        </div>
      `}`;
  } catch (err) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-text">加载失败：${esc(err.message)}</div>
      </div>`;
  }
}

async function clearLog() {
  if (!logDate) return;
  if (!await confirm(`确认清空 ${logDate} 的日志？`)) return;
  try {
    await api(`/api/container?date=${logDate}`, { method: 'DELETE' });
    toast('已清空');
    logDates = logDates.filter(d => d !== logDate);
    logDate = logDates[0] || '';
    await loadLogContent();
  } catch (err) { toast(err.message); }
}

// ===== Settings =====
const TIMEZONE_OPTIONS = [
  'Asia/Shanghai', 'Asia/Tokyo', 'Asia/Seoul', 'Asia/Singapore', 'Asia/Hong_Kong',
  'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles',
  'Europe/London', 'Europe/Paris', 'Europe/Berlin', 'Europe/Moscow',
  'Australia/Sydney', 'Pacific/Auckland', 'UTC',
];

const RETENTION_OPTIONS = [
  { label: '7 天', value: 7 },
  { label: '14 天', value: 14 },
  { label: '30 天（推荐）', value: 30 },
  { label: '60 天', value: 60 },
  { label: '90 天', value: 90 },
  { label: '180 天', value: 180 },
  { label: '365 天', value: 365 },
];

const MAX_HISTORY_OPTIONS = [
  { label: '5 条', value: 5 },
  { label: '10 条', value: 10 },
  { label: '20 条（推荐）', value: 20 },
  { label: '50 条', value: 50 },
  { label: '100 条', value: 100 },
];

async function loadSettingsView() {
  document.getElementById('topbar-action').style.display = 'none';

  const config = await api('/api/config');
  const container = document.getElementById('view-settings');

  container.innerHTML = `
    <div class="settings-group">
      <div class="settings-group-title">基本设置</div>
      <div class="settings-list">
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
          <span class="settings-label">保留时长</span>
          <select id="set-retention" class="settings-value-select">
            ${RETENTION_OPTIONS.map(o => `<option value="${o.value}" ${config.logRetentionDays===o.value?'selected':''}>${o.label}</option>`).join('')}
            ${!RETENTION_OPTIONS.some(o => o.value === config.logRetentionDays) ? `<option value="${config.logRetentionDays}" selected>${config.logRetentionDays} 天</option>` : ''}
          </select>
        </div>
        <div class="settings-row">
          <span class="settings-label">最大记录数</span>
          <select id="set-maxhistory" class="settings-value-select">
            ${MAX_HISTORY_OPTIONS.map(o => `<option value="${o.value}" ${config.maxRunHistory===o.value?'selected':''}>${o.label}</option>`).join('')}
            ${!MAX_HISTORY_OPTIONS.some(o => o.value === config.maxRunHistory) ? `<option value="${config.maxRunHistory}" selected>${config.maxRunHistory} 条</option>` : ''}
          </select>
        </div>
      </div>
    </div>

    <div class="settings-group">
      <div class="settings-group-title">Webhook</div>
      <div class="settings-list">
        <div class="settings-row">
          <span class="settings-label">保存原始请求</span>
          <input type="checkbox" class="toggle" id="set-webhook-cache" ${config.webhookCacheEnabled ? 'checked' : ''}>
        </div>
        <div class="settings-row">
          <span class="settings-hint">开启后将保存最近 20 条 CloudDrive2 原始请求到日志目录，用于调试排查</span>
        </div>
      </div>
    </div>

    <div class="settings-group">
      <div class="settings-group-title">修改密码</div>
      <div class="settings-list">
        <div class="settings-row settings-inline-form">
          <input type="password" id="set-new-pw" placeholder="新密码（至少 8 位）" class="settings-form-input">
          <input type="password" id="set-confirm-pw" placeholder="确认新密码" class="settings-form-input">
          <button class="btn btn-primary btn-sm" onclick="changePassword()">修改密码</button>
        </div>
      </div>
    </div>

    <div class="settings-group">
      <div class="settings-group-title">备份恢复</div>
      <div class="settings-list">
        <div class="settings-row clickable" onclick="exportBackup()">
          <span class="settings-label">导出备份</span>
          <span class="settings-value">导出 JSON →</span>
        </div>
        <div class="settings-row settings-inline-form">
          <div class="settings-hint">导入将覆盖当前所有数据</div>
          <div class="settings-inline-row">
            <input type="file" id="backup-file" accept=".json" style="flex:1;font-size:13px;font-family:var(--font)">
            <button class="btn btn-primary btn-sm" onclick="importBackup()">导入</button>
          </div>
        </div>
      </div>
    </div>

    <div class="mt-12">
      <button class="btn btn-primary btn-block" onclick="saveSettings()">保存设置</button>
    </div>
    <div class="mt-8">
      <button class="btn btn-ghost btn-block btn-text-danger" onclick="doLogout()">退出登录</button>
    </div>
  `;
}

async function saveSettings() {
  const cleanup = document.getElementById('set-cleanup').checked;
  const retention = Number(document.getElementById('set-retention').value);
  const maxHistory = Number(document.getElementById('set-maxhistory').value);
  const webhookCache = document.getElementById('set-webhook-cache')?.checked || false;

  try {
    await api('/api/config', { method: 'PUT', body: {
      logCleanupEnabled: cleanup,
      logRetentionDays: retention, maxRunHistory: maxHistory,
      webhookCacheEnabled: webhookCache,
    }});
    runsMaxHistory = maxHistory;
    toast('已保存');
  } catch (err) { toast(err.message); }
}

async function changePassword() {
  const newPw = document.getElementById('set-new-pw').value;
  const confirmPw = document.getElementById('set-confirm-pw').value;
  if (newPw.length < 8) { toast('密码至少 8 位'); return; }
  if (newPw !== confirmPw) { toast('两次密码不一致'); return; }
  try {
    const res = await api('/api/auth/password', { method: 'PUT', body: { newPassword: newPw } });
    token = res.token; localStorage.setItem('strmg.token', token);
    document.getElementById('set-new-pw').value = '';
    document.getElementById('set-confirm-pw').value = '';
    // Reconnect WebSocket with new token
    if (wsConnection) { wsConnection.close(); wsConnection = null; }
    connectFileChangeWS();
    toast('密码已修改');
  } catch (err) { toast(err.message); }
}

async function doLogout() {
  if (!await confirm('确认退出登录？', '退出', 'btn-primary')) return;
  try { await api('/api/auth/logout', { method: 'POST' }); } catch {}
  token = null; localStorage.removeItem('strmg.token');
  if (wsConnection) { wsConnection.close(); wsConnection = null; }
  showLoginForm();
}

// ===== Backup =====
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
  if (!await confirm('导入将覆盖所有数据，确认继续？')) return;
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

// ===== Init =====
initAuth();
