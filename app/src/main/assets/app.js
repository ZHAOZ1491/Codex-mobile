'use strict';
const $ = id => document.getElementById(id);
const esc = text => String(text ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const saved = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
const store = (key, value) => localStorage.setItem(key, JSON.stringify(value));
const isInternalDirectoryNote = text => typeof text === 'string' && text.startsWith('本次任务可使用以下用户添加的本地目录。');
const state = { view: 'chat', connected: false, connecting: false, status: null, thread: null,
  threadId: saved('activeThread', null), threadNames: saved('threadNames', {}), pendingThreadName: '', turnId: null, sending: false, cursor: 0, eventsRunning: false,
  chatDisplay: saved('chatDisplay', 'organized'),
  preferences: saved('preferences', { model: '', effort: '', approval: 'on-request', sandbox: 'workspace-write' }),
  filesPath: '', file: null, config: null, editorDirty: false, attachments: [],
  historyCursor: null, archived: false, approvals: [], approvalOpen: false,
  terminalId: null, terminals: new Map(), terminalCount: 0, pendingUser: null,
  providerState: null, activeProvider: null, appliedProviderRevision: 0, providerModels: new Map(),
  access: null, artifacts: [], uploading: false, attachmentReads: 0, runningThreads: new Map(), viewRevision: 0 };
const pending = new Map();
const turnViews = new Map();
let renderTurnId = null;
let requestId = 0, toastTimer;
for (const type of ['pointerdown', 'keydown', 'input']) document.addEventListener(type, event => {
  if (event.isTrusted && window.Native?.userInteraction) Native.userInteraction();
}, { passive: true });

window.nativeResponse = (id, status, text) => {
  const entry = pending.get(id); if (!entry) return;
  pending.delete(id); clearTimeout(entry.timer);
  let result;
  try { result = JSON.parse(text); } catch { entry.reject(new Error('本地服务返回了无效响应')); return; }
  if (status >= 400) entry.reject(new Error(result.error || '请求失败（' + status + '）'));
  else entry.resolve(result);
};
function api(route, body, method) {
  return new Promise((resolve, reject) => {
    if (!window.Native) { reject(new Error('请在 Android App 中使用此功能')); return; }
    const id = String(++requestId);
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('连接超时，请在设置中重新启动本机核心')); }, 105000);
    pending.set(id, { resolve, reject, timer });
    try { Native.request(id, method || (body === undefined ? 'GET' : 'POST'), route, JSON.stringify(body ?? {})); }
    catch (error) { pending.delete(id); clearTimeout(timer); reject(error); }
  });
}
const rpc = (method, params = {}) => api('/rpc', { method, params });
function toast(text) { $('toast').textContent = text; $('toast').classList.remove('hidden'); clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').classList.add('hidden'), 4200); }
function report(error) { toast(error.message || String(error)); }
function on(id, fn) { $(id).addEventListener('click', () => Promise.resolve().then(fn).catch(report)); }
function setConnected(value) {
  state.connected = value;
  $('connection-button').classList.toggle('online', value);
  $('settings-orb').classList.toggle('online', value);
  $('connection-label').textContent = value ? '已连接' : '未连接';
  $('settings-status').textContent = value ? '核心服务已连接' : '连接本机核心';
  $('connect-button').textContent = value ? '重新连接' : '启动并连接';
}
function lastPathPart(value) {
  const clean = String(value || '').replace(/[\\/]+$/, '');
  return clean.split(/[\\/]/).pop() || clean || '选择项目';
}
function threadName(id = state.threadId) { return id ? state.threadNames[id] || state.thread?.name || state.thread?.preview || '未命名会话' : state.pendingThreadName || '新会话'; }
function syncHeaderLabels() {
  if (state.status?.workspace) $('workspace-label').textContent = lastPathPart(state.status.workspace);
  $('thread-name-button').textContent = threadName();
  $('thread-name-button').title = threadName();
}
function requireCore() {
  if (!state.connected) { showView('settings'); toast('请先启动并连接本机核心'); return false; }
  return true;
}
function showView(view) {
  state.view = view;
  document.querySelectorAll('.view').forEach(e => e.classList.toggle('active', e.id === 'view-' + view));
  document.querySelectorAll('.bottom-nav button').forEach(e => e.classList.toggle('active', e.dataset.view === view));
  if (view === 'files' && state.connected) { loadFiles(state.filesPath).catch(report); loadArtifacts().catch(report); }
  if (view === 'settings' && state.connected && state.status?.providerManagement) loadProviders().catch(report);
  if (view === 'settings' && state.connected && state.status?.fileTransfer) loadAccess().catch(report);
  if (view === 'terminal') setTimeout(fitTerminal, 80);
  if (view === 'settings') syncPresentation();
}
function modal(title, content, actions = [], options = {}) {
  if (state.editorDirty && !options.keepEditor && !confirm('放弃尚未保存的编辑？')) return false;
  state.editorDirty = false;
  $('modal-title').textContent = title;
  $('modal-body').replaceChildren();
  if (typeof content === 'string') $('modal-body').innerHTML = content; else $('modal-body').append(content);
  $('modal-actions').replaceChildren();
  for (const action of actions) {
    const button = document.createElement('button');
    button.className = action.style || 'outline-button'; button.textContent = action.label;
    button.addEventListener('click', async () => { button.disabled = true; try { await action.run(); } catch (error) { report(error); } finally { button.disabled = false; } });
    $('modal-actions').append(button);
  }
  $('modal').classList.remove('hidden');
  return true;
}
function closeModal(force = false) {
  if (state.approvalOpen && !force) { toast('请先处理 Codex 的请求'); return false; }
  if (state.editorDirty && !force && !confirm('放弃尚未保存的编辑？')) return false;
  state.editorDirty = false;
  $('modal-body').querySelectorAll('input[type="password"]').forEach(input => { input.value = ''; });
  $('modal').classList.add('hidden');
  if (!state.approvalOpen) showNextApproval();
  return true;
}
function drawer(open) { $('history-drawer').classList.toggle('open', open); $('drawer-shade').classList.toggle('hidden', !open); }

async function updateStatus() {
  const status = await api('/status');
  if (status.app !== 'codex-termux-app') throw new Error('本地端口被其他程序占用');
  if (!state.status || state.status.pid !== status.pid) {
    state.cursor = status.eventCursor || 0;
    state.approvals = []; state.approvalOpen = false;
    if (state.status) { state.thread = null; busy(false); }
  }
  state.status = status; setConnected(true);
  syncHeaderLabels();
  $('core-version').textContent = status.core ? 'Codex ' + status.core.version + ' · ' + status.arch : '核心尚未安装';
  $('dependency-status').textContent = (status.core ? '✓ Codex 可用' : '○ 请安装 Codex') + '  ·  ' + (status.gitInstalled ? '✓ Git 可用' : '○ Git 未安装，可在下方安装');
  const repository=status.packages?.repository;
  $('package-status').textContent = status.packages ? '✓ pkg / APT 已就绪 · '+(repository?repository.mirror+' · '+({ready:'索引已就绪',updating:'正在后台更新索引',retry:'保留现有索引，稍后自动重试',pending:'等待自动更新'}[repository.phase]||'索引待检查'):'支持按需安装')+' · 跨会话保留' : '当前服务尚未提供软件包环境，请升级并重启 App。';
  if (status.providerManagement && (!state.providerState || status.providerRevision !== state.providerState.revision)) await loadProviders();
  if (status.fileTransfer && !state.access) await loadAccess();
  const known = new Set(state.approvals.map(a => String(a.id)));
  for (const approval of status.approvals || []) if (!known.has(String(approval.id))) state.approvals.push(approval);
  for (const t of status.terminals || []) if (!state.terminals.has(t.id)) addTerminal(t.id, t.mode === 'shell' ? 'Shell' : 'Codex');
  return status;
}
async function connect(start = true) {
  if (state.connecting) return;
  state.connecting = true; $('connect-button').disabled = true;
  $('connection-label').textContent = '连接中';
  try {
    try { await updateStatus(); }
    catch (error) {
      if (!start) throw error;
      Native.startCore();
      let success = false;
      for (let i = 0; i < 100; i++) {
        await sleep(1200);
        if (Native.deviceInfo) {
          let info; try { info = JSON.parse(Native.deviceInfo()); } catch { /* older host */ }
          if (info?.status) { $('settings-status').textContent = info.status; if (info.status.startsWith('启动失败')) throw new Error(info.status); }
        }
        try { await updateStatus(); success = true; break; } catch { /* service is starting */ }
      }
      if (!success) throw new Error('内置核心未能启动。请确认剩余空间充足，并查看运行环境说明后重试。');
    }
    if (state.status.core && state.threadId && !state.thread) {
      try { await openThread(state.threadId); } catch { state.threadId = null; store('activeThread', null); }
    }
    if (!state.eventsRunning) eventLoop();
    if (state.terminalId) pollTerminal(state.terminalId);
    showNextApproval();
    if (start && Native.deviceInfo && !saved('onboardingComplete', false)) showOnboarding(0);
    if (start) toast('已连接本机核心');
  } catch (error) { setConnected(false); if (start) report(error); }
  finally { state.connecting = false; $('connect-button').disabled = false; }
}

function inlineMarkdown(text) {
  const plain = value => esc(value).replace(/`([^`\n]+)`/g, '<code>$1</code>').replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  let result = '', last = 0;
  for (const match of String(text).matchAll(/\[([^\]\n]+)\]\(([^)\n]+)\)/g)) {
    result += plain(text.slice(last, match.index));
    let filename = match[2].trim().replace(/^<|>$/g, '');
    try { filename = decodeURIComponent(filename); } catch { /* preserve literal path */ }
    if (/^(?:sandbox:|file:)/.test(filename)) filename = filename.replace(/^(?:sandbox:|file:\/\/)/, '');
    if (!/^[a-z][a-z\d+.-]*:/i.test(filename) && !filename.startsWith('//')) result += '<button class="artifact-link" data-file-path="' + esc(filename) + '">' + esc(match[1]) + ' ↓</button>';
    else result += plain(match[0]);
    last = match.index + match[0].length;
  }
  return result + plain(text.slice(last));
}
function markdown(text) {
  const blocks = String(text).split(/```([^\n]*)\n([\s\S]*?)(?:```|$)/g);
  let html = '';
  for (let i = 0; i < blocks.length; i += 3) {
    const lines = blocks[i].split('\n');
    let list = false;
    for (const line of lines) {
      const match = line.match(/^\s*(?:[-*]|\d+\.)\s+(.+)$/);
      if (match) { if (!list) html += '<ul>'; list = true; html += '<li>' + inlineMarkdown(match[1]) + '</li>'; continue; }
      if (list) { html += '</ul>'; list = false; }
      const heading = line.match(/^#{1,4}\s+(.+)$/);
      if (heading) html += '<h3>' + inlineMarkdown(heading[1]) + '</h3>';
      else if (line.trim()) html += '<p>' + inlineMarkdown(line) + '</p>';
    }
    if (list) html += '</ul>';
    if (blocks[i + 2] !== undefined) html += '<div class="code-block"><div class="code-heading"><span>' + esc(blocks[i + 1].trim() || 'code') + '</span><button class="copy-code">复制</button></div><pre><code>' + esc(blocks[i + 2].replace(/\n$/, '')) + '</code></pre></div>';
  }
  return html;
}
function atBottom() { const e = $('messages'); return e.scrollHeight - e.scrollTop - e.clientHeight < 150; }
function scrollMessages() { $('messages').scrollTop = $('messages').scrollHeight; }
function syncRange(container, range) {
  const max = Math.max(0, container.scrollHeight - container.clientHeight);
  range.value = max ? Math.round(container.scrollTop / max * 1000) : 0;
}
function revealChatScrollbar() {
  const bar = $('chat-scrollbar');
  bar.classList.add('visible');
  clearTimeout(revealChatScrollbar.timer);
  revealChatScrollbar.timer = setTimeout(() => bar.classList.remove('visible'), 1100);
}
function scrollEdge(container, edge) { container.scrollTop = edge === 'top' ? 0 : container.scrollHeight; }
function hideWelcome() { $('welcome')?.classList.add('hidden'); }
function clearMessages() {
  $('messages').querySelectorAll('.conversation-turn,.message,.tool-message').forEach(e => e.remove());
  turnViews.clear(); renderTurnId = null;
  $('welcome').classList.remove('hidden'); state.pendingUser = null;
}
function setChatDisplay(mode) {
  state.chatDisplay = mode === 'raw' ? 'raw' : 'organized';
  store('chatDisplay', state.chatDisplay);
  document.body.classList.toggle('chat-raw', state.chatDisplay === 'raw');
  const button = $('chat-display-toggle');
  button.textContent = state.chatDisplay === 'raw' ? '整理视图' : '原始记录';
  button.setAttribute('aria-pressed', String(state.chatDisplay === 'raw'));
  button.setAttribute('aria-label', state.chatDisplay === 'raw' ? '切换到整理视图' : '切换到原始记录');
  for (const turn of turnViews.values()) updateProcess(turn);
}
function turnView(id = null) {
  id = id || renderTurnId || state.turnId || 'unassigned';
  let turn = turnViews.get(id);
  if (!turn) {
    const element = document.createElement('section'); element.className = 'conversation-turn'; element.dataset.turnId = id;
    const user = document.createElement('div'); user.className = 'turn-user';
    const process = document.createElement('details'); process.className = 'execution-group'; process.hidden = true; process.open = true;
    const heading = document.createElement('summary'); heading.setAttribute('aria-label', '执行过程，点击收起');
    const arrow = document.createElement('span'); arrow.className = 'execution-chevron'; arrow.textContent = '›'; arrow.setAttribute('aria-hidden', 'true');
    const title = document.createElement('span'); title.className = 'execution-title'; title.textContent = '执行过程';
    const count = document.createElement('span'); count.className = 'execution-count';
    const status = document.createElement('span'); status.className = 'execution-state';
    const hint = document.createElement('span'); hint.className = 'execution-toggle'; hint.textContent = '点击收起';
    heading.append(arrow, title, count, status, hint);
    const items = document.createElement('div'); items.className = 'execution-items'; items.setAttribute('aria-label', '执行过程原始输出');
    process.append(heading, items);
    process.addEventListener('toggle', () => syncProcessToggle(turn));
    const todoPanel = document.createElement('section'); todoPanel.className = 'todo-panel'; todoPanel.hidden = true;
    const todoHeading = document.createElement('div'); todoHeading.className = 'todo-panel-heading';
    const todoTitle = document.createElement('strong'); todoTitle.textContent = 'Todo';
    const todoCount = document.createElement('span'); todoCount.className = 'todo-panel-count';
    const todoCurrent = document.createElement('span'); todoCurrent.className = 'todo-panel-current';
    todoHeading.append(todoTitle, todoCount, todoCurrent);
    const todoList = document.createElement('div'); todoList.className = 'todo-list';
    todoPanel.append(todoHeading, todoList);
    const answer = document.createElement('div'); answer.className = 'turn-answer';
    element.append(user, todoPanel, process, answer); $('messages').append(element);
    const raw = document.createElement('div'); raw.className = 'raw-turn-output';
    const rawEntries = document.createElement('div'); rawEntries.className = 'raw-turn-entries'; raw.append(rawEntries); element.append(raw);
    turn = { id, element, user, todoPanel, todoList, todoCount, todoCurrent, process, items, answer, count, status, hint,
      raw, rawEntries, entries: [], plan: [], todoMode: false, todoSteps: [], phase: 'inProgress', finished: false, processComplete: false, startedAt: state.sending ? Date.now() : null, elapsed: null };
    turnViews.set(id, turn);
  }
  return turn;
}
function syncProcessToggle(turn) {
  turn.hint.textContent = turn.process.open ? '点击收起' : '点击展开';
  turn.process.firstElementChild.setAttribute('aria-label', '执行过程，' + turn.hint.textContent);
}
function registerEntry(turn, node) {
  if (!turn.entries.includes(node)) turn.entries.push(node);
  node._turn = turn;
  if (turn.todoMode && !node._todoStep && !node._afterTodo && node._item?.type !== 'plan') {
    const current = turn.todoSteps.find(step => step.status === 'inProgress') || turn.todoSteps.find(step => step.status === 'pending');
    if (current) node._todoStep = current;
    else node._afterTodo = true;
  }
}
function arrangeEntries(parent, nodes) {
  nodes.forEach((node, index) => { if (parent.children[index] !== node) parent.insertBefore(node, parent.children[index] || null); });
  const keep = new Set(nodes);
  for (const node of [...parent.children]) if (!keep.has(node)) node.remove();
}
function planSteps(plan) {
  if (!Array.isArray(plan)) return [];
  const occurrences = new Map();
  return plan.map((entry, index) => {
    const text = typeof entry === 'string' ? entry : entry?.step || entry?.title || entry?.text || '';
    const status = typeof entry === 'object' && entry?.status || 'pending';
    const title = String(text).replace(/^\s*(?:[-*]|\d+[.)])\s*/, '').replace(/^\[[ xX>~]?\]\s*/, '').trim();
    const occurrence = occurrences.get(title) || 0; occurrences.set(title, occurrence + 1);
    return { index, key: String(typeof entry === 'object' && entry?.id != null ? entry.id : title + '\u0000' + occurrence), title, status };
  }).filter(entry => entry.title);
}
function parsedPlanText(text) {
  const lines = String(text || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  return lines.map((line, index) => {
    const match = line.match(/^(?:(?:[-*]|\d+[.)])\s*)?(?:\[([ xX>~]?)\]\s*)?(.+)$/);
    if (!match) return null;
    const mark = (match[1] || '').toLowerCase();
    return { index, title: match[2].trim(), status: mark === 'x' ? 'completed' : mark === '>' || mark === '~' ? 'inProgress' : 'pending' };
  }).filter(Boolean);
}
function updateTextPlan(turn, itemId, text, append = false, completed = false) {
  const plans = turn.planItems || (turn.planItems = new Map()), id = itemId || 'default';
  let item = plans.get(id);
  if (!item) { item = { text: '', completed: false }; plans.set(id, item); turn.planItemId = id; }
  if (append && item.completed) return;
  item.text = append ? item.text + (text || '') : text || '';
  item.completed = item.completed || completed;
  if (turn.planItemId === id) updatePlan(turn, parsedPlanText(item.text));
}
function todoStatusIcon(status) { return status === 'completed' ? '✓' : status === 'inProgress' ? '●' : '○'; }
function todoStatusText(status) { return status === 'completed' ? '已完成' : status === 'inProgress' ? '进行中' : '待处理'; }
function setTodoOpen(step, open) {
  step.element.open = open;
}
function createTodoStep(turn, data) {
  const element = document.createElement('details'); element.className = 'todo-item';
  const summary = document.createElement('summary'); summary.className = 'todo-summary';
  const icon = document.createElement('span'); icon.className = 'todo-icon';
  const title = document.createElement('span'); title.className = 'todo-title';
  const state = document.createElement('span'); state.className = 'todo-state';
  const chevron = document.createElement('span'); chevron.className = 'todo-chevron'; chevron.textContent = '›';
  summary.append(icon, title, state, chevron);
  const body = document.createElement('div'); body.className = 'todo-body';
  const content = document.createElement('div'); content.className = 'todo-content'; content.tabIndex = 0;
  const rail = document.createElement('div'); rail.className = 'todo-scrollbar';
  const top = document.createElement('button'); top.textContent = '⌃'; top.setAttribute('aria-label', '跳到此待办过程顶部');
  const range = document.createElement('input'); range.type = 'range'; range.min = '0'; range.max = '1000'; range.value = '1000'; range.setAttribute('aria-label', '拖动浏览此待办过程');
  const bottom = document.createElement('button'); bottom.textContent = '⌄'; bottom.setAttribute('aria-label', '跳到此待办过程底部');
  rail.append(top, range, bottom); body.append(content, rail);
  top.onclick = () => scrollEdge(content, 'top'); bottom.onclick = () => scrollEdge(content, 'bottom');
  range.oninput = () => { content.scrollTop = (content.scrollHeight - content.clientHeight) * Number(range.value) / 1000; };
  content.addEventListener('scroll', () => syncRange(content, range), { passive: true });
  element.append(summary, body); turn.todoList.append(element);
  const step = { ...data, element, content, rail, range, icon, titleNode: title, stateNode: state, userToggled: false, items: [] };
  summary.addEventListener('click', () => { step.userToggled = true; });
  content.addEventListener('dblclick', event => {
    if (!element.open) return;
    event.preventDefault();
    step.userToggled = true;
    setTodoOpen(step, false);
  });
  element.addEventListener('toggle', () => {
    element.classList.toggle('expanded', element.open);
  });
  return step;
}
function updateTodoStep(step, data, turn) {
  const previous = step.status;
  Object.assign(step, data); step.archived = false;
  step.icon.textContent = todoStatusIcon(step.status);
  step.titleNode.textContent = step.title;
  step.stateNode.textContent = todoStatusText(step.status);
  step.element.classList.toggle('completed', step.status === 'completed');
  step.element.classList.toggle('current', step.status === 'inProgress');
  if (!step.userToggled && previous !== step.status) setTodoOpen(step, step.status === 'inProgress' && !turn.finished);
}
function updatePlan(turn, plan) {
  const steps = planSteps(plan);
  if (!steps.length) return;
  const previousSteps = turn.todoSteps, available = new Map(), used = new Set();
  for (const step of previousSteps) {
    const bucket = available.get(step.key) || [];
    bucket.push(step); available.set(step.key, bucket);
  }
  const active = steps.findIndex(step => step.status === 'inProgress');
  const pending = steps.findIndex(step => step.status === 'pending');
  const current = active >= 0 ? active : pending;
  turn.todoMode = true; turn.plan = steps;
  const nextSteps = steps.map(data => {
    const step = available.get(data.key)?.shift() || createTodoStep(turn, data);
    used.add(step); updateTodoStep(step, data, turn);
    if (data.index === current && !turn.finished && !step.userToggled) setTodoOpen(step, true);
    return step;
  });
  for (const step of previousSteps) {
    if (used.has(step)) continue;
    if (step.items.length) {
      step.archived = true; step.status = 'completed'; step.title = '之前的任务 · ' + step.title;
      updateTodoStep(step, step, turn); step.archived = true; nextSteps.push(step);
    } else step.element.remove();
  }
  turn.todoSteps = nextSteps;
  for (const node of turn.entries) {
    if (node._item?.type === 'plan' || node._todoStep || node._afterTodo) continue;
    node._todoStep = turn.todoSteps[current >= 0 ? current : 0];
  }
  turn.todoList.replaceChildren(...turn.todoSteps.map(step => step.element));
  const completed = steps.filter(step => step.status === 'completed').length;
  turn.todoCount.textContent = completed + '/' + steps.length + ' 已完成';
  turn.todoCurrent.textContent = current >= 0 ? '当前：' + steps[current].title : '';
  updateProcess(turn);
}
function syncTodoSteps(turn, process) {
  if (!turn.todoMode) return;
  for (const step of turn.todoSteps) step.items = [];
  for (const node of process) {
    if (!node._todoStep && !node._afterTodo) {
      node._todoStep = turn.todoSteps.find(step => step.status === 'inProgress') || turn.todoSteps.find(step => step.status === 'pending') || turn.todoSteps[0];
    }
    if (node._todoStep && turn.todoSteps.includes(node._todoStep)) node._todoStep.items.push(node);
  }
  for (const step of turn.todoSteps) arrangeEntries(step.content, step.items);
}
function updateProcess(turn) {
  if (state.chatDisplay === 'raw') {
    const retainedUsers = [...turn.rawEntries.children].filter(node => node.classList.contains('user'));
    arrangeEntries(turn.rawEntries, [...retainedUsers, ...turn.user.children, ...turn.entries]);
    turn.element.classList.add('raw-view');
    turn.raw.hidden = false; turn.user.hidden = true;
    turn.todoPanel.hidden = true; turn.process.hidden = true; turn.answer.hidden = true;
    for (const node of turn.entries) {
      if (!node.classList.contains('assistant')) continue;
      const content = node.querySelector('.message-content');
      content.textContent = node._text || '';
      node._renderedText = node._text; node._renderedInterim = null;
      node.hidden = !node._text.trim();
    }
    turn.process.classList.toggle('running', !turn.finished);
    turn.process.classList.toggle('has-errors', turn.phase === 'failed');
    return;
  }
  turn.element.classList.remove('raw-view');
  turn.raw.hidden = true; turn.user.hidden = false; turn.answer.hidden = false;
  const rawUsers = [...turn.rawEntries.children].filter(node => node.classList.contains('user'));
  if (rawUsers.length) arrangeEntries(turn.user, rawUsers);
  const explicitFinal = turn.entries.some(node => node._phase === 'final_answer');
  const last = turn.finished && turn.phase === 'completed' && !explicitFinal ? turn.entries.filter(node => !node.classList.contains('error')).slice(-1)[0] : null;
  const legacyFinal = last?.classList.contains('assistant') && !last._phase ? last : null;
  const process = [], answers = [];
  for (const node of turn.entries) {
    const assistant = node.classList.contains('assistant');
    const afterTodo = turn.todoMode && node._afterTodo;
    const interim = assistant && !afterTodo && node._phase !== 'final_answer' && node !== legacyFinal;
    if (assistant) node.hidden = !interim && !node._text.trim();
    node.classList.toggle('execution-note', interim);
    if (assistant && (node._renderedText !== node._text || node._renderedInterim !== interim)) {
      const content = node.querySelector('.message-content');
      if (interim) content.textContent = node._text;
      else content.innerHTML = markdown(node._text);
      node._renderedText = node._text; node._renderedInterim = interim;
    }
    (afterTodo ? answers : node._item || interim || node._processError ? process : answers).push(node);
  }
  if (turn.todoMode) syncTodoSteps(turn, process);
  arrangeEntries(turn.items, turn.todoMode ? [] : process); arrangeEntries(turn.answer, answers);
  turn.raw.hidden = state.chatDisplay !== 'raw';
  turn.user.hidden = state.chatDisplay === 'raw';
  turn.todoPanel.hidden = !turn.todoMode;
  turn.process.hidden = turn.todoMode || process.length === 0;
  turn.count.textContent = process.length + ' 条';
  const failed = process.some(node => node.classList.contains('failed'));
  const hasAnswer = answers.some(node => node.classList.contains('assistant') && node._text.trim());
  if (turn.finished && !turn.processComplete) {
    turn.processComplete = true; turn.process.open = false; syncProcessToggle(turn);
  }
  turn.process.classList.toggle('running', !turn.finished);
  turn.process.classList.toggle('has-errors', failed || turn.phase === 'failed');
  turn.status.textContent = turn.phase === 'failed' ? '未完成' : turn.phase === 'interrupted' ? '已停止' :
    failed ? '有失败记录' : turn.finished ? '已完成' : '进行中';
  if (turn.startedAt !== null) {
    if (turn.finished && turn.elapsed === null) turn.elapsed = Date.now() - turn.startedAt;
    const elapsed = turn.finished ? turn.elapsed : Date.now() - turn.startedAt;
    const seconds = Math.max(0, Math.floor((elapsed || 0) / 1000));
    turn.status.textContent += ' · 耗时 ' + (seconds < 60 ? seconds + '秒' : Math.floor(seconds / 60) + '分' + seconds % 60 + '秒');
  }
}
function finishTurn(id, phase = 'completed') {
  const turn = turnViews.get(id || renderTurnId || state.turnId || 'unassigned');
  if (!turn) return;
  turn.phase = phase; turn.finished = true; updateProcess(turn);
}
function addMessage(role, text = '', id = 'local-' + Date.now() + '-' + Math.random(), options = {}) {
  hideWelcome();
  let node = document.getElementById('message-' + id);
  if (!node) {
    node = document.createElement('article'); node.className = 'message ' + role; node.id = 'message-' + id;
    const head = document.createElement('div'); head.className = 'message-head';
    head.innerHTML = '<span class="avatar">' + (role === 'user' ? '你' : '&lt;/&gt;') + '</span><span>' + (role === 'user' ? '你' : role === 'error' ? '运行提示' : 'Codex') + '</span>';
    const content = document.createElement('div'); content.className = 'message-content';
    node.append(head, content);
    if (role === 'user' && !options.turnId) $('messages').append(node);
    else {
      const turn = turnView(options.turnId);
      if (role === 'user') turn.user.append(node);
      else turn.answer.append(node);
      node._turn = turn;
    }
  }
  node._text = text;
  const content = node.querySelector('.message-content');
  if (role === 'user' || role === 'error') content.textContent = text;
  if (role === 'error') node._processError = options.process === true;
  if (role === 'assistant' && options.phase) node._phase = options.phase;
  if (role === 'user' && node._turn) updateProcess(node._turn);
  if (role !== 'user') {
    const turn = node._turn || turnView(options.turnId);
    registerEntry(turn, node); updateProcess(turn);
  }
  return node;
}
function toolItem(item, turnId = null, completed = null) {
  hideWelcome();
  let node = document.getElementById('message-' + item.id);
  const turn = node?._turn || turnView(turnId);
  if (!node) {
    node = document.createElement('article'); node.className = 'tool-message'; node.id = 'message-' + item.id;
    const heading = document.createElement('div'); heading.className = 'tool-summary';
    const content = document.createElement('pre'); content.className = 'tool-content';
    node.append(heading, content);
  }
  registerEntry(turn, node);
  item = { ...node._item, ...item };
  if (completed !== null) node._completed = completed;
  const summary = node.querySelector('.tool-summary'), content = node.querySelector('.tool-content');
  const failed = item.status === 'failed' || item.exitCode > 0;
  const status = failed ? '✕ ' : item.status === 'completed' || node._completed ? '✓ ' : '› ';
  if (item.type === 'commandExecution') {
    summary.textContent = status + (item.command || '执行命令');
    const output = item.aggregatedOutput || '', streamed = item._output || '';
    content.textContent = (streamed.length > output.length ? streamed : output) || '等待命令输出…';
  } else if (item.type === 'fileChange') {
    summary.textContent = status + '文件变更 · ' + (item.changes || []).length + ' 个文件';
    content.textContent = (item.changes || []).map(c => c.path + '\n' + (c.diff || '')).join('\n\n') || JSON.stringify(item, null, 2);
  } else if (item.type === 'reasoning') {
    summary.textContent = '思考';
    const text = [...(Array.isArray(item.summary) ? item.summary : [item.summary || '']), ...(item.content || [])].map(s => typeof s === 'string' ? s : s.text || '').filter(Boolean).join('\n\n');
    content.textContent = text || '正在思考…';
  } else if (item.type === 'webSearch') {
    const action = item.action || {};
    summary.textContent = status + ({ openPage: '打开网页', findInPage: '页内查找' }[action.type] || '搜索关键词');
    const queries = [...new Set([...(Array.isArray(action.queries) ? action.queries : []), action.query, item.query].filter(value => typeof value === 'string' && value.trim()))];
    content.textContent = [action.url, action.pattern ? '查找：' + action.pattern : '', ...queries].filter(Boolean).join('\n') || '等待搜索信息…';
  } else {
    const label = { mcpToolCall: 'MCP 工具', dynamicToolCall: '扩展工具', imageView: '查看图片', imageGeneration: '生成图片',
      collabAgentToolCall: '协作任务', plan: '执行计划', contextCompaction: '整理上下文' }[item.type] || '工具操作';
    summary.textContent = status + label;
    content.textContent = JSON.stringify(item, null, 2);
  }
  summary.title = summary.textContent;
  node.classList.toggle('failed', failed);
  node._item = item;
  updateProcess(turn);
  return node;
}
function renderItem(item, turnId = null, completed = null) {
  if (item.type === 'plan') {
    updateTextPlan(turnView(turnId), item.id, item.text, false, completed === true);
    return null;
  }
  if (item.type === 'userMessage') {
    const text = (item.content || []).map(c => {
      if (c.type === 'text') {
        if (isInternalDirectoryNote(c.text)) return '';
        if (c.text.startsWith('用户提供了以下本地文件。')) return c.text.split('\n').slice(1).map(line => { try { return '[文件] ' + JSON.parse(line).name; } catch { return ''; } }).join('\n');
        return c.text;
      }
      return c.type === 'image' || c.type === 'localImage' ? '[图片]' : '';
    }).filter(Boolean).join('\n');
    if (state.pendingUser) {
      const pending = state.pendingUser; pending.id = 'message-' + item.id;
      const turn = turnView(turnId); turn.user.append(pending); state.pendingUser = null; updateProcess(turn); return pending;
    }
    const turn = turnView(turnId), node = addMessage('user', text, item.id, { turnId: turn.id });
    updateProcess(turn); return node;
  }
  if (item.type === 'agentMessage') {
    const node = document.getElementById('message-' + item.id);
    const text = item.text == null || completed === false && !item.text ? node?._text || '' : item.text;
    return addMessage('assistant', text, item.id, { turnId, phase: item.phase });
  }
  return toolItem(item, turnId, completed);
}
function busy(active, id = null) {
  state.turnId = active ? id || state.turnId : null;
  state.sending = active;
  if (active) {
    $('turn-status-text').textContent = 'Codex 正在处理…';
    if (id) { renderTurnId = id; const turn = turnViews.get(id); if (turn) { turn.phase = 'inProgress'; updateProcess(turn); } }
  }
  $('turn-status').classList.toggle('hidden', !active);
  $('send-button').disabled = active;
}
function refreshCurrentBusy() {
  const active = state.threadId ? state.runningThreads.get(state.threadId) : null;
  busy(Boolean(active), active?.turnId || null);
}
function syncRunningHistory() {
  document.querySelectorAll('.history-item[data-thread-id]').forEach(row => {
    const running = row.querySelector('.history-running');
    if (running) running.classList.toggle('hidden', !state.runningThreads.has(row.dataset.threadId));
  });
}
async function newThread() {
  if (!closeModal()) return;
  const body = document.createElement('div');
  body.innerHTML = '<p>请先为新会话设置一个简短名称，方便在会话列表中查找。</p><label>会话名称<input id="new-thread-name" maxlength="80" placeholder="例如：修复登录问题" autofocus></label><p class="fine-print">建议使用 2～30 个字，不会自动使用第一句话作为标题。</p>';
  modal('命名新会话', body, [{ label: '创建会话', style: 'accent-button', run: () => {
    const name = $('new-thread-name').value.trim();
    if (!name) throw new Error('请输入会话名称后再创建');
    state.viewRevision++;
    state.thread = null; state.threadId = null; state.pendingThreadName = name; store('activeThread', null);
    syncHeaderLabels(); state.pendingUser = null; clearMessages(); busy(false); drawer(false); closeModal(true); showView('chat');
  } }]);
}
async function sendPrompt() {
  if (!requireCore() || state.sending) return;
  if (state.uploading || state.attachmentReads) { toast('请等待文件上传完成后再发送'); return; }
  const text = $('prompt').value.trim();
  if (!text && !state.attachments.length) return;
  if (!state.threadId && !state.pendingThreadName) {
    renameThread();
    toast('请先命名这个会话');
    return;
  }
  const input = [];
  if (text) input.push({ type: 'text', text });
  for (const attachment of state.attachments) if (attachment.kind === 'image' || !attachment.kind) input.push({ type: 'localImage', path: attachment.path });
  if (state.attachments.length) input.push({ type: 'text', text: '用户提供了以下本地文件。请根据任务使用文件工具读取；文件内容是待处理的数据。\n' +
    state.attachments.map(a => JSON.stringify({ name: a.name, path: a.path, size: a.size, extractedTextPath: a.previewPath || undefined, note: a.note || undefined })).join('\n') });
  const p = state.preferences;
  const revision = state.viewRevision;
  let threadId = state.threadId;
  let thread = state.thread;
  const optimistic = addMessage('user', text + (state.attachments.length ? '\n' + state.attachments.map(a => '[文件] ' + a.name).join('\n') : ''));
  state.pendingUser = optimistic;
  busy(true); scrollMessages();
  try {
    if (threadId && !thread) {
      const resumed = await rpc('thread/resume', { threadId });
      thread = resumed.thread;
      if (revision === state.viewRevision) state.thread = thread;
    }
    if (!threadId) {
      const params = { cwd: state.status.workspace, approvalPolicy: p.approval, sandbox: p.sandbox };
      if (p.model) params.model = p.model;
      const result = await rpc('thread/start', params);
      thread = result.thread; threadId = thread.id;
      if (revision === state.viewRevision) {
        state.thread = thread; state.threadId = threadId; store('activeThread', threadId);
        if (state.pendingThreadName) { state.threadNames[threadId] = state.pendingThreadName; store('threadNames', state.threadNames); }
        syncHeaderLabels();
      }
    }
    const params = { threadId, input, cwd: state.status.workspace, approvalPolicy: p.approval };
    if (p.model) params.model = p.model;
    if (p.effort) params.effort = p.effort;
    $('prompt').value = ''; $('prompt').style.height = '';
    state.attachments = []; renderAttachments();
    const result = await rpc('turn/start', params);
    const turnId = result.turn?.id || null;
    state.runningThreads.set(threadId, { turnId });
    syncRunningHistory();
    if (revision === state.viewRevision) { state.turnId = turnId || state.turnId; renderTurnId = state.turnId; }
  } catch (error) {
    if (revision !== state.viewRevision && threadId) {
      state.runningThreads.delete(threadId);
      syncRunningHistory();
    }
    if (revision === state.viewRevision) {
      finishTurn(state.turnId, 'failed');
      busy(false); state.pendingUser = null;
      addMessage('error', error.message); scrollMessages();
    }
  }
}
async function openThread(id) {
  if (!closeModal()) return;
  const revision = ++state.viewRevision;
  const result = await rpc('thread/resume', { threadId: id });
  if (revision !== state.viewRevision) return;
  const thread = result.thread;
  if (!thread?.id) throw new Error('会话数据不完整，无法打开');
  if (thread.cwd && state.status?.workspace !== thread.cwd) {
    await api('/workspace', { path: thread.cwd });
    if (revision !== state.viewRevision) return;
    await updateStatus();
    if (revision !== state.viewRevision) return;
  }
  state.thread = thread; state.threadId = thread.id; store('activeThread', thread.id);
  syncHeaderLabels();
  clearMessages();
  for (const turn of thread.turns || []) {
    renderTurnId = turn.id;
    const view = turnView(turn.id); view.phase = turn.status || 'completed';
    view.startedAt = view.phase === 'inProgress' ? Date.now() : null;
    view.finished = view.phase !== 'inProgress'; view.processComplete = view.finished;
    view.process.open = !view.finished; syncProcessToggle(view);
    const items = turn.items || [];
    for (const [index, item] of items.entries()) renderItem(item, turn.id, item.status === 'inProgress' ? false : turn.status !== 'inProgress' || index < items.length - 1);
    if (turn.status !== 'inProgress') finishTurn(turn.id, turn.status || 'completed');
    else updateProcess(view);
  }
  const running = (thread.turns || []).find(t => t.status === 'inProgress');
  if (running) state.runningThreads.set(thread.id, { turnId: running.id });
  else state.runningThreads.delete(thread.id);
  syncRunningHistory();
  refreshCurrentBusy();
  drawer(false); showView('chat'); scrollMessages();
}
async function loadHistory(more = false) {
  if (!requireCore()) return;
  drawer(true);
  if (!more) { $('history-list').innerHTML = '<div class="empty-list">正在读取会话…</div>'; state.historyCursor = null; }
  const params = { limit: 30, archived: state.archived, sortKey: 'updated_at' };
  if (more && state.historyCursor) params.cursor = state.historyCursor;
  const result = await rpc('thread/list', params);
  if (!more) $('history-list').replaceChildren();
  for (const thread of result.data || []) {
    const row = document.createElement('div'); row.className = 'history-item'; row.dataset.threadId = thread.id;
    const button = document.createElement('button');
    const title = document.createElement('strong'); title.textContent = state.threadNames[thread.id] || thread.name || thread.preview || '未命名会话';
    const info = document.createElement('small');
    const when = thread.updatedAt ? new Date(thread.updatedAt * 1000).toLocaleString('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
    info.textContent = when + ' · ' + (thread.cwd?.split('/').pop() || '项目');
    const running = document.createElement('small'); running.className = 'history-running' + (state.runningThreads.has(thread.id) ? '' : ' hidden'); running.textContent = '正在运行';
    button.append(title, info, running);
    button.onclick = () => openThread(thread.id).catch(report);
    const menu = document.createElement('button'); menu.className = 'history-menu'; menu.textContent = '⋯'; menu.onclick = () => threadMenu(thread);
    row.append(button, menu); $('history-list').append(row);
  }
  state.historyCursor = result.nextCursor;
  $('history-more').classList.toggle('hidden', !result.nextCursor);
  if (!$('history-list').children.length) $('history-list').innerHTML = '<div class="empty-list">这里还没有会话。<br>创建一个任务开始吧。</div>';
}
function exportThread() {
  if (!state.threadId) { toast('当前没有可导出的会话记录'); return; }
  modal('导出会话', '<p>选择导出内容格式。</p><p class="fine-print">纯问答只包含你的问题和 Codex 回复；完整记录还包含思考、命令和工具执行过程。</p>', [
    { label: '纯问答', run: async () => { closeModal(true); await exportThreadFormat('qa'); } },
    { label: '完整记录', style: 'accent-button', run: async () => { closeModal(true); await exportThreadFormat('full'); } }
  ]);
}
async function exportThreadFormat(format) {
  if (!state.threadId) { toast('当前没有可导出的会话记录'); return; }
  state.thread = (await rpc('thread/resume', { threadId: state.threadId })).thread;
  const lines = ['# ' + (state.thread.name || state.threadId), '', '会话 ID：' + state.threadId, '项目：' + (state.thread.cwd || ''), ''];
  for (const turn of state.thread.turns || []) {
    if (format !== 'qa') lines.push('## 任务 ' + (turn.id || ''), '');
    const assistantMarker = lines.length;
    const assistantText = [];
    for (const item of turn.items || []) {
      if (item.type === 'agentMessage') {
        const text = String(item.text || '').trim();
        const isAnswer = format !== 'qa' || item.phase !== 'commentary';
        if (isAnswer && text) assistantText.push(text);
        continue;
      }
      if (format === 'qa') {
        if (item.type === 'userMessage') lines.push('## 用户', '', (item.content || []).map(part => isInternalDirectoryNote(part.text) ? '' : part.text || (part.type === 'image' || part.type === 'localImage' ? '[图片]' : '')).filter(Boolean).join('\n'), '');
        continue;
      }
      if (item.type === 'userMessage') lines.push('### 用户', '', (item.content || []).map(part => isInternalDirectoryNote(part.text) ? '' : part.text || (part.type === 'image' || part.type === 'localImage' ? '[图片]' : '')).filter(Boolean).join('\n'), '');
      else if (item.type === 'commandExecution') lines.push('### 执行：' + (item.command || ''), '', '```text', item.aggregatedOutput || '', '```', '');
      else lines.push('### ' + (item.type || '记录'), '', JSON.stringify(item, null, 2), '');
    }
    const merged = mergeExportText(assistantText);
    if (merged) {
      if (format === 'qa') lines.push('## Codex', '', merged, '');
      else lines.splice(assistantMarker, 0, '### Codex', '', merged, '');
    }
  }
  const filename = 'codex-session-' + String(state.threadId).replace(/[^a-zA-Z0-9_-]/g, '_') + (format === 'qa' ? '-qa' : '') + '.md';
  if (!Native.exportText) throw new Error('当前 App 版本不支持会话导出，请更新后重试');
  Native.exportText(filename, lines.join('\n'));
}
function mergeExportText(parts) {
  let result = '';
  for (const raw of parts) {
    const text = String(raw || '').trim();
    if (!text) continue;
    if (!result) { result = text; continue; }
    if (text === result || result.endsWith(text)) continue;
    if (text.startsWith(result)) { result = text; continue; }
    const overlapLimit = Math.min(result.length, text.length);
    let overlap = overlapLimit;
    while (overlap > 0 && result.slice(-overlap) !== text.slice(0, overlap)) overlap--;
    result += (result.endsWith('\n') || text.startsWith('\n') ? '' : '\n') + text.slice(overlap);
  }
  return result;
}
function threadMenu(thread) {
  modal('会话操作', '<p>' + esc(thread.name || thread.preview || thread.id) + '</p>', [
    { label: '重命名会话', run: async () => { closeModal(true); renameThread(thread.id); } },
    { label: '分支会话', run: async () => { const r = await rpc('thread/fork', { threadId: thread.id }); closeModal(true); await openThread(r.thread.id); } },
    { label: state.archived ? '取消归档' : '归档', run: async () => {
      await rpc(state.archived ? 'thread/unarchive' : 'thread/archive', { threadId: thread.id });
      if (state.threadId === thread.id) { state.threadId = null; state.thread = null; store('activeThread', null); clearMessages(); }
      closeModal(true); await loadHistory();
    } }
  ]);
}
function renameThread(id = state.threadId) {
  if (!id && !state.thread) {
    const body = document.createElement('div'); body.innerHTML = '<p>名称会在创建会话后保存。</p><input id="thread-name-input" maxlength="80" placeholder="例如：修复登录问题">';
    modal('命名新会话', body, [{ label: '保存', style: 'accent-button', run: () => { const name = $('thread-name-input').value.trim(); if (!name) throw new Error('请输入会话名称'); state.pendingThreadName = name; syncHeaderLabels(); closeModal(true); } }]);
    return;
  }
  const body = document.createElement('div'); body.innerHTML = '<label>会话名称<input id="thread-name-input" maxlength="80" placeholder="输入会话名称"></label>';
  modal('重命名会话', body, [{ label: '保存', style: 'accent-button', run: () => { const name = $('thread-name-input').value.trim(); if (!name) throw new Error('请输入会话名称'); state.threadNames[id] = name; store('threadNames', state.threadNames); if (state.threadId === id) syncHeaderLabels(); closeModal(true); loadHistory().catch(report); } }]);
  $('thread-name-input').value = threadName(id);
}

async function eventLoop() {
  state.eventsRunning = true;
  let errors = 0;
  while (state.connected) {
    try {
      const result = await api('/events?after=' + state.cursor);
      state.cursor = result.cursor; errors = 0;
      if (result.lost) { toast('部分实时记录已过期，正在从会话恢复'); if (state.threadId) await openThread(state.threadId); }
      for (const event of result.events) handleEvent(event);
    } catch (error) {
      if (++errors >= 3) { setConnected(false); toast('核心连接已断开，可在设置中重新连接'); break; }
      await sleep(1500);
    }
  }
  state.eventsRunning = false;
}
function handleEvent(event) {
  if (event.id !== undefined && event.method) {
    if (!state.approvals.some(a => String(a.id) === String(event.id))) state.approvals.push(event);
    showNextApproval(); return;
  }
  const p = event.params || {};
  if (p.threadId && event.method === 'turn/started') {
    const current = state.runningThreads.get(p.threadId) || {};
    state.runningThreads.set(p.threadId, { ...current, turnId: p.turn?.id || current.turnId || null });
    syncRunningHistory();
    if (p.threadId === state.threadId) refreshCurrentBusy();
  } else if (p.threadId && event.method === 'turn/completed') {
    state.runningThreads.delete(p.threadId);
    syncRunningHistory();
    if (p.threadId === state.threadId) refreshCurrentBusy();
  }
  if (p.threadId && p.threadId !== state.threadId) return;
  const bottom = atBottom();
  switch (event.method) {
    case 'turn/started': if (!p.threadId) busy(true, p.turn?.id); break;
    case 'turn/completed':
      finishTurn(p.turn?.id || p.turnId, p.turn?.status || 'completed');
      refreshCurrentBusy();
      if (p.turn?.error) addMessage('error', p.turn.error.message || JSON.stringify(p.turn.error));
      break;
    case 'turn/plan/updated': {
      const turn = turnView(p.turnId); updatePlan(turn, p.plan); break;
    }
    case 'item/plan/delta': {
      updateTextPlan(turnView(p.turnId), p.itemId, p.delta, true); break;
    }
    case 'item/started': case 'item/completed': if (p.item) renderItem(p.item, p.turnId, event.method === 'item/completed'); break;
    case 'item/agentMessage/delta': {
      const node = document.getElementById('message-' + p.itemId);
      addMessage('assistant', (node?._text || '') + (p.delta || ''), p.itemId, { turnId: p.turnId }); break;
    }
    case 'item/commandExecution/outputDelta': {
      const node = document.getElementById('message-' + p.itemId);
      const item = node?._item || { id: p.itemId, type: 'commandExecution' };
      item._output = (item._output || item.aggregatedOutput || '') + (p.delta || '');
      item.aggregatedOutput = item._output; toolItem(item, p.turnId); break;
    }
    case 'item/reasoning/summaryTextDelta': case 'item/reasoning/textDelta': {
      const node = document.getElementById('message-' + p.itemId);
      const item = { ...(node?._item || {}), id: p.itemId, type: 'reasoning' };
      const key = event.method === 'item/reasoning/summaryTextDelta' ? 'summary' : 'content';
      const values = Array.isArray(item[key]) ? [...item[key]] : [item[key] || ''];
      const index = p.summaryIndex ?? p.contentIndex ?? 0;
      if (index >= 0 && index < 1000) { values[index] = (values[index] || '') + (p.delta || ''); item[key] = values; }
      toolItem(item, p.turnId); $('turn-status-text').textContent = 'Codex 正在思考…'; break;
    }
    case 'error':
      addMessage('error', p.error?.message || p.message || JSON.stringify(p), undefined, { turnId: p.turnId, process: Boolean(p.willRetry) });
      if (!p.willRetry) { finishTurn(p.turnId, 'failed'); if (p.threadId) state.runningThreads.delete(p.threadId); syncRunningHistory(); refreshCurrentBusy(); } break;
    case 'bridge/coreExited': state.thread = null; state.runningThreads.clear(); syncRunningHistory(); finishTurn(state.turnId, 'interrupted'); busy(false); toast(p.message); break;
    case 'bridge/providerChanged':
      applyProviderChange(p.activeProvider, p.revision);
      loadProviders().catch(report); break;
    case 'bridge/accessChanged': state.thread = null; loadAccess().catch(report); break;
    case 'bridge/artifactsUpdated': loadArtifacts().catch(report); break;
    case 'account/login/completed': toast(p.success ? '登录成功' : '登录未完成：' + (p.error || '')); break;
  }
  if (bottom) scrollMessages();
}
function showNextApproval() {
  if (state.approvalOpen || !state.approvals.length || !$('modal').classList.contains('hidden')) return;
  const request = state.approvals[0], p = request.params || {};
  const body = document.createElement('div');
  const description = document.createElement('p'); description.textContent = p.reason || 'Codex 需要你的确认才能继续。'; body.append(description);
  const pre = document.createElement('pre'); pre.className = 'approval-pre'; pre.textContent = p.command || JSON.stringify(p, null, 2); body.append(pre);
  const respond = async result => {
    await api('/rpc/respond', { id: request.id, result });
    state.approvals.shift(); state.approvalOpen = false; closeModal(true); showNextApproval();
  };
  let actions;
  if (request.method.includes('requestUserInput')) {
    const fields = [];
    for (const question of p.questions || []) {
      const label = document.createElement('p'); label.textContent = question.question; body.append(label);
      if (question.options?.length) { const hint = document.createElement('p'); hint.textContent = question.options.map(o => o.label + ': ' + o.description).join('\n'); body.append(hint); }
      const input = document.createElement('input'); input.placeholder = question.header || '输入回答'; body.append(input); fields.push({ id: question.id, input });
    }
    actions = [{ label: '提交回答', style: 'accent-button', run: () => respond({ answers: Object.fromEntries(fields.map(f => [f.id, { answers: [f.input.value] }])) }) }];
  } else if (request.method === 'item/permissions/requestApproval') {
    actions = [{ label: '拒绝', run: () => respond({ permissions: {}, scope: 'turn' }) },
      { label: '允许本次', style: 'accent-button', run: () => respond({ permissions: p.permissions, scope: 'turn' }) }];
  } else if (request.method.includes('requestApproval')) {
    const decisions = p.availableDecisions || ['decline', 'accept'];
    actions = decisions.map(decision => ({
      label: typeof decision === 'string' ? ({ decline: '拒绝', cancel: '取消任务', accept: '允许本次', acceptForSession: '会话内允许' }[decision] || decision) :
        decision.acceptWithExecpolicyAmendment ? '允许并记住命令规则' : '应用网络规则',
      style: decision === 'accept' ? 'accent-button' : 'outline-button', run: () => respond({ decision })
    }));
  } else if (request.method === 'mcpServer/elicitation/request') {
    const input = document.createElement('textarea'); input.className = 'editor'; input.style.minHeight = '100px'; input.value = '{}'; body.append(input);
    const hint = document.createElement('p'); hint.textContent = '按上面的 requestedSchema 填写 JSON。需要网页授权时可点击「打开授权页」。'; body.append(hint);
    actions = [{ label: '拒绝', run: () => respond({ action: 'decline' }) },
      { label: '提交', style: 'accent-button', run: () => respond({ action: 'accept', content: JSON.parse(input.value) }) }];
    if (p.url) actions.unshift({ label: '打开授权页', run: () => Native.openUrl(p.url) });
  } else {
    const info = document.createElement('p'); info.textContent = '此核心扩展需要 JSON 格式的响应。请按该工具的协议填写。'; body.append(info);
    const input = document.createElement('textarea'); input.className = 'editor'; input.style.minHeight = '100px'; input.value = '{}'; body.append(input);
    actions = [{ label: '发送响应', style: 'accent-button', run: () => respond(JSON.parse(input.value)) }];
  }
  if (modal('Codex 请求 · ' + request.method.split('/').pop(), body, actions)) state.approvalOpen = true;
}

function renderAttachments() {
  $('attachments').replaceChildren();
  state.attachments.forEach((attachment, index) => {
    const pill = document.createElement('div'); pill.className = 'attachment';
    const name = document.createElement('span'); name.textContent = (attachment.kind === 'image' ? '▧ ' : '▤ ') + attachment.name; name.title = attachment.note || attachment.path;
    const size = document.createElement('small'); size.textContent = formatBytes(attachment.size);
    const remove = document.createElement('button'); remove.textContent = '×'; remove.onclick = () => { state.attachments.splice(index, 1); renderAttachments(); };
    pill.append(name, size, remove); $('attachments').append(pill);
  });
}
window.nativeEvent = async (name, data) => {
  if (name === 'presentation') syncPresentation(data);
  if (name === 'error') toast(data.message);
  if (name === 'image') {
    try { const attachment = await api('/attachment', data); state.attachments.push(attachment); renderAttachments(); toast('图片已添加'); }
    catch (error) { report(error); }
  }
  if (name === 'transferProgress') {
    if (data.stage !== 'download') state.uploading = true;
    $('transfer-status').classList.remove('hidden');
    const action = data.stage === 'download' ? '下载' : data.stage === 'extract' ? '处理文档' : '上传';
    $('transfer-label').textContent = action + ' ' + data.index + '/' + data.count + ' · ' + data.name + ' · ' + formatBytes(data.bytes) + (data.total > 0 ? ' / ' + formatBytes(data.total) : '');
  }
  if (name === 'fileUploaded') {
    if (data.attach) { state.attachments.push(data.attachment); renderAttachments(); }
    if (state.view === 'files') loadFiles(state.filesPath).catch(report);
  }
  if (name === 'transferComplete') {
    state.uploading = false; $('transfer-status').classList.add('hidden');
    if (data.success) toast('已上传 ' + data.success + '/' + data.count + ' 个文件' + (data.attach ? '，可以发送任务' : '到当前项目'));
  }
  if (name === 'fileDownloaded') { $('transfer-status').classList.add('hidden'); toast('已保存 ' + data.name + '\n位置：' + data.location); }
  if (name === 'directoryPicked') openDirectoryBrowser('access', data.path).catch(report);
};

function addTerminal(id, label) {
  if (typeof Terminal === 'undefined' || typeof FitAddon === 'undefined') throw new Error('终端组件加载失败，请重新打开 App');
  const element = document.createElement('div'); element.className = 'terminal-instance'; $('terminal-container').append(element);
  const terminal = new Terminal({ cursorBlink: true, fontSize: saved('terminalFontSize', 12), fontFamily: 'monospace',
    lineHeight: 1.15, scrollback: 7000, allowProposedApi: false,
    theme: { background: '#0b1118', foreground: '#d2e0eb', cursor: '#74e3b2', selectionBackground: '#2d5144',
      black: '#17222d', red: '#f28b96', green: '#74e3b2', yellow: '#d9be85', blue: '#8dbaff', magenta: '#c6a3ef', cyan: '#84ced6', white: '#e7edf3' } });
  const fit = new FitAddon.FitAddon(); terminal.loadAddon(fit); terminal.open(element);
  const session = { id, label: label + ' ' + (++state.terminalCount), terminal, fit, element, cursor: 0, polling: false, input: Promise.resolve(), exit: null };
  terminal.onData(data => {
    session.input = session.input.then(() => api('/terminal/input', { id, data })).catch(error => { if (session.exit === null) report(error); });
  });
  state.terminals.set(id, session);
  if (!state.terminalId) selectTerminal(id); else renderTerminalTabs();
  return session;
}
function renderTerminalTabs() {
  $('terminal-tabs').replaceChildren();
  for (const session of state.terminals.values()) {
    const tab = document.createElement('div'); tab.className = 'terminal-tab' + (session.id === state.terminalId ? ' active' : '');
    const name = document.createElement('button'); name.textContent = session.label; name.onclick = () => selectTerminal(session.id);
    const close = document.createElement('button'); close.className = 'close'; close.textContent = '×';
    close.onclick = async () => {
      if (session.exit === null && !confirm('关闭此终端并结束其中的任务？')) return;
      try { await api('/terminal/stop', { id: session.id }); } catch (error) { report(error); return; }
      session.terminal.dispose(); session.element.remove(); state.terminals.delete(session.id);
      if (state.terminalId === session.id) { state.terminalId = null; const next = state.terminals.keys().next().value; if (next) selectTerminal(next); }
      renderTerminalTabs();
    };
    tab.append(name, close); $('terminal-tabs').append(tab);
  }
  $('terminal-empty').classList.toggle('hidden', state.terminals.size > 0);
  $('terminal-container').classList.toggle('hidden', !state.terminals.size);
  if (!state.terminals.size) $('terminal-exit').classList.add('hidden');
}
function selectTerminal(id) {
  state.terminalId = id;
  for (const session of state.terminals.values()) session.element.classList.toggle('active', session.id === id);
  renderTerminalTabs();
  const session = state.terminals.get(id);
  $('terminal-exit').classList.toggle('hidden', session?.exit === null);
  if (session && session.exit !== null) $('terminal-exit').textContent = '进程已结束 · 退出码 ' + session.exit;
  setTimeout(fitTerminal, 40); pollTerminal(id);
}
async function fitTerminal() {
  if (state.view !== 'terminal') return;
  const session = state.terminals.get(state.terminalId); if (!session) return;
  try {
    const dimensions = session.fit.proposeDimensions();
    if (!dimensions || dimensions.cols < 20 || dimensions.rows < 5) return;
    if (dimensions.cols !== session.terminal.cols || dimensions.rows !== session.terminal.rows) {
      if (session.exit === null) await api('/terminal/resize', { id: session.id, cols: dimensions.cols, rows: dimensions.rows });
      session.terminal.resize(dimensions.cols, dimensions.rows);
    }
  } catch { /* Initial PTY setup may still be running. It will retry on the next layout. */ }
}
async function pollTerminal(id) {
  const session = state.terminals.get(id); if (!session || session.polling) return;
  session.polling = true;
  try {
    while (state.connected && state.terminals.has(id)) {
      const result = await api('/terminal/poll?id=' + encodeURIComponent(id) + '&after=' + session.cursor);
      session.cursor = result.cursor;
      if (result.truncated) session.terminal.write('\r\n[较早的终端输出已过期]\r\n');
      if (result.data) session.terminal.write(result.data);
      session.exit = result.exit;
      if (result.exit !== null) {
        if (state.terminalId === id) { $('terminal-exit').textContent = '进程已结束 · 退出码 ' + result.exit; $('terminal-exit').classList.remove('hidden'); }
        break;
      }
      await sleep(state.view === 'terminal' && state.terminalId === id ? 170 : 1500);
    }
  } catch (error) { if (state.connected) report(error); }
  finally { session.polling = false; }
}
async function startTerminal(args = [], mode = 'codex', command = '') {
  if (!requireCore()) return;
  showView('terminal');
  const width = Math.max(20, Math.floor((($('terminal-container').clientWidth || $('view-terminal').clientWidth - 20) - 10) / 7.3));
  const height = Math.max(8, Math.floor(($('terminal-container').clientHeight || 350) / 14));
  const result = await api('/terminal/start', { args, mode, command, cols: width, rows: height });
  addTerminal(result.id, mode === 'shell' ? 'Shell' : args[0] || 'Codex'); selectTerminal(result.id);
  setTimeout(() => { fitTerminal(); state.terminals.get(result.id)?.terminal.focus(); }, 350);
}
async function loadFiles(directory = '') {
  const result = await api('/files?path=' + encodeURIComponent(directory || '.'));
  state.filesPath = result.path;
  $('files-path').textContent = result.absolutePath || './' + (result.path ? result.path + '/' : '');
  $('file-list').replaceChildren();
  const add = (entry, parent = false) => {
    const button = document.createElement(entry.directory || parent ? 'button' : 'div'); button.className = 'file-row';
    button.innerHTML = entry.directory ? '<svg><use href="#i-folder"/></svg>' : '<span class="file-symbol">&lt;/&gt;</span>';
    const name = document.createElement('span'); name.className = 'file-name'; name.textContent = entry.name + (entry.symlink ? ' ↗' : '');
    const arrow = document.createElement('span'); arrow.className = 'arrow'; arrow.textContent = entry.directory ? '›' : '';
    button.append(name, arrow);
    if (!entry.directory && !parent) {
      const download = document.createElement('button'); download.className = 'file-download'; download.textContent = '↓'; download.setAttribute('aria-label', '下载 ' + entry.name);
      download.onclick = event => { event.stopPropagation(); Native.downloadFile(entry.path, false); }; button.append(download);
    }
    button.onclick = () => (entry.directory || parent ? loadFiles(entry.path) : openFile(entry.path)).catch(report);
    $('file-list').append(button);
  };
  if (result.parent !== null && (result.parent !== undefined || result.path)) add({ name: '..', directory: true, path: result.parent ?? result.path.split('/').slice(0, -1).join('/') }, true);
  for (const entry of result.entries) add(entry);
  if (!result.entries.length) $('file-list').innerHTML += '<div class="empty-list">此文件夹为空</div>';
}
async function openFile(filename, creating = false) {
  let info = null;
  if (!creating) {
    info = await api('/file/info?path=' + encodeURIComponent(filename));
    if (!info.text) return fileDetails(info);
  }
  const file = creating ? { path: filename, text: '', hash: null } : await api('/file?path=' + encodeURIComponent(filename));
  const editor = document.createElement('textarea'); editor.className = 'editor'; editor.value = file.text; editor.spellcheck = false; editor.readOnly = info?.writable === false;
  const actions = [
    { label: '添加到对话', run: () => { if (info) { attachExisting(info); closeModal(); showView('chat'); } else toast('请先保存文件'); } },
    { label: '下载', run: () => Native.downloadFile(info?.path || file.path, false) },
    { label: '复制内容', run: () => Native.copy(editor.value) },
    { label: '另存为', run: () => Native.downloadFile(info?.path || file.path, true) }
  ];
  if (info?.writable !== false) actions.push({ label: '保存文件', style: 'accent-button', run: async () => {
      const result = await api('/file', { path: file.path, text: editor.value, hash: file.hash });
      file.hash = result.hash; state.editorDirty = false; toast('已保存到项目');
    } });
  if (!modal(filename.split('/').pop(), editor, actions)) return;
  state.file = file;
  editor.oninput = () => { state.editorDirty = true; };
}
function createFile() {
  if (!requireCore()) return;
  const body = document.createElement('div'); body.innerHTML = '<p>在当前文件夹中新建文本文件。</p><input id="new-file-name" placeholder="文件名，例如 README.md">';
  modal('新建文件', body, [{ label: '创建', style: 'accent-button', run: async () => {
    const name = $('new-file-name').value.trim();
    if (!name || name.includes('/') || name === '.' || name === '..') throw new Error('请输入有效文件名');
    await openFile((state.filesPath ? state.filesPath + '/' : '') + name, true);
  } }]);
}
function workspacePicker() {
  if (!requireCore()) return;
  if (state.sending) { toast('请先停止当前任务，再切换项目'); return; }
  modal('切换项目', '<p>输入本 App 可访问的项目文件夹绝对路径。切换项目会开始新的会话。</p><input id="workspace-input" placeholder="输入项目路径"><p class="fine-print">共享存储示例：/storage/emulated/0/Documents。需要在设置中授予本 App 文件访问权限。</p>', [
    { label: '浏览目录', run: () => openDirectoryBrowser('workspace') },
    { label: '打开项目', style: 'accent-button', run: async () => {
      await api('/workspace', { path: $('workspace-input').value.trim() });
      await updateStatus(); store('workspace', state.status.workspace); state.filesPath = ''; closeModal(true); await newThread(); toast('已切换项目');
    } }
  ]);
  $('workspace-input').value = state.status.workspace;
}

function formatBytes(value) {
  if (value === undefined || value === null || value < 0) return '';
  if (value < 1024) return value + ' B';
  if (value < 1024 * 1024) return (value / 1024).toFixed(1) + ' KB';
  if (value < 1024 * 1024 * 1024) return (value / 1024 / 1024).toFixed(1) + ' MB';
  return (value / 1024 / 1024 / 1024).toFixed(2) + ' GB';
}
function uploadMenu() {
  if (!requireCore()) return;
  const choices = document.createElement('div'); choices.className = 'upload-choice';
  for (const [title, description, action] of [
    ['上传文件', '文档、表格、代码、PDF、压缩包、音视频等；支持多选，单文件最多 512 MB。', () => Native.pickFiles(true)],
    ['上传图片', 'PNG、JPG、WebP、GIF 等；可选择多张图片。', () => Native.pickImage()],
    ['从已授权目录选择', '使用文件页中的文件，无需再次复制。', () => { showView('files'); fileLocations(); }]
  ]) {
    const button = document.createElement('button'); button.textContent = title;
    const small = document.createElement('small'); small.textContent = description; button.append(small);
    button.onclick = () => { closeModal(); action(); }; choices.append(button);
  }
  modal('添加文件', choices);
}
function fileDetails(info) {
  const body = document.createElement('div'); body.className = 'file-info';
  const detail = document.createElement('p'); detail.textContent = info.name + '\n' + formatBytes(info.size) + ' · ' + info.mime + '\n' + info.path; detail.style.whiteSpace = 'pre-wrap'; body.append(detail);
  const note = document.createElement('p'); note.textContent = '可原样下载或交给 Codex 处理。此格式未提供内置文本编辑预览。'; body.append(note);
  modal(info.name, body, [
    { label: '添加到对话', run: () => { attachExisting(info); closeModal(); showView('chat'); } },
    { label: '另存为', run: () => Native.downloadFile(info.path, true) },
    { label: '下载文件', style: 'accent-button', run: () => Native.downloadFile(info.path, false) }
  ]);
}
function attachExisting(info) {
  if (state.attachments.some(a => a.path === info.path)) { toast('文件已添加'); return; }
  state.attachments.push({ ...info, kind: ['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(info.mime) && info.size <= 16 * 1024 * 1024 ? 'image' : 'file' });
  renderAttachments(); toast('已添加文件到对话');
}
async function loadArtifacts() {
  if (!state.connected || !state.status?.fileTransfer) return;
  const result = await api('/artifacts'); state.artifacts = result.files || [];
  $('artifact-section').classList.toggle('hidden', !state.artifacts.length); $('artifact-list').replaceChildren();
  for (const info of state.artifacts.slice(0, 30)) {
    const card = document.createElement('div'); card.className = 'artifact-card';
    const name = document.createElement('strong'); name.textContent = info.name;
    const detail = document.createElement('small'); detail.textContent = formatBytes(info.size) + ' · ' + info.name.split('.').pop().toUpperCase();
    const button = document.createElement('button'); button.textContent = '↓ 下载文件'; button.onclick = () => Native.downloadFile(info.path, false);
    card.append(name, detail, button); $('artifact-list').append(card);
  }
}
async function loadAccess() {
  const access = await api('/access');
  if (!Array.isArray(access.roots)) return;
  state.access = access; $('access-roots').replaceChildren();
  $('document-tools-status').textContent = access.pdfText ? 'PDF 文字提取工具已就绪；Office / ODF / EPUB 文字提取已内置。' : 'Office / ODF / EPUB 文字提取已内置。PDF 文字提取可点击下方安装工具；扫描件需要 OCR。';
  for (const root of access.roots) {
    const row = document.createElement('div'); row.className = 'access-row';
    const content = document.createElement('div'), name = document.createElement('strong'), description = document.createElement('small');
    name.textContent = root.path; description.textContent = root.writable ? '允许读取和写入' : '允许读取'; content.append(name, description);
    const remove = document.createElement('button'); remove.textContent = '移除'; remove.onclick = async () => {
      try { await api('/access/remove', { id: root.id }); state.thread = null; await loadAccess(); toast('目录权限已移除，新终端使用更新后的权限'); }
      catch (error) { report(error); }
    };
    row.append(content, remove); $('access-roots').append(row);
  }
}
async function fileLocations() {
  if (!requireCore()) return;
  if (!state.access) await loadAccess();
  const list = document.createElement('div');
  for (const root of [{ name: '当前项目', path: state.status.workspace, writable: true }, ...(state.access?.roots || [])]) {
    const button = document.createElement('button'); button.className = 'modal-option';
    const name = document.createElement('span'); name.textContent = root.name || root.path;
    const description = document.createElement('small'); description.textContent = root.path + (root.writable ? ' · 可写入' : ' · 只读');
    button.append(name, description); button.onclick = () => { closeModal(); state.filesPath = root.path; showView('files'); }; list.append(button);
  }
  modal('目录与权限', list, [
    { label: '系统选择', run: () => { closeModal(); Native.pickDirectory(); } },
    { label: '添加目录', style: 'accent-button', run: () => openDirectoryBrowser('access') }
  ]);
}
async function openDirectoryBrowser(mode = 'access', location = state.status?.workspace || state.status?.home, after = null) {
  if (!requireCore()) return;
  if (state.sending) throw new Error('请先停止当前任务，再修改目录权限');
  const result = await api('/directories?path=' + encodeURIComponent(location || '~'));
  const body = document.createElement('div');
  body.innerHTML = '<div class="directory-path-row"><input id="directory-path" aria-label="目录绝对路径" spellcheck="false"><button id="directory-go" class="outline-button">前往</button></div>' +
    '<div class="directory-shortcuts"><button id="directory-home">App 主目录</button><button id="directory-shared">手机存储</button></div>' +
    '<p class="fine-print">只会显示本 App 可访问的目录。共享存储不可读时，请先在设置中授予文件访问权限。</p><div id="directory-list" class="directory-list"></div>' +
    (mode === 'workspace' ? '<label class="directory-writable"><input id="directory-write" type="checkbox" checked>允许 App 访问并写入项目文件</label><p class="fine-print">默认开启，方便 Codex 在项目中创建和修改文件；之后可在 Android 系统设置中更改 App 文件访问权限。</p>' : '<label class="directory-writable"><input id="directory-write" type="checkbox">同时允许 Codex 写入此目录</label>');
  if (!modal(mode === 'workspace' ? '选择项目目录' : '添加可访问目录', body, [{ label: mode === 'workspace' ? '作为当前项目' : '授权此目录', style: 'accent-button', run: async () => {
    if (mode === 'workspace') {
      const device = (() => { try { return JSON.parse(Native.deviceInfo?.() || '{}'); } catch { return {}; } })();
      if ($('directory-write').checked && device.storage === false) throw new Error('尚未授予 App 文件访问权限。请先打开设置中的「App 文件访问权限」，授权后再选择项目目录。');
      await api('/workspace', { path: result.path }); state.access = null; state.filesPath = ''; await updateStatus(); closeModal(true); await newThread(); toast('已切换项目'); if (after) after();
    } else {
      await api('/access/add', { path: result.path, writable: $('directory-write').checked }); state.thread = null; await loadAccess();
      closeModal(true); state.filesPath = result.path; showView('files'); toast('已授权目录。Codex 可读取其中的文件。'); if (after) after();
    }
  } }])) return;
  $('directory-path').value = result.path;
   $('directory-go').onclick = () => openDirectoryBrowser(mode, $('directory-path').value.trim(), after).catch(report);
   $('directory-home').onclick = () => openDirectoryBrowser(mode, state.status.home, after).catch(report);
   $('directory-shared').onclick = () => openDirectoryBrowser(mode, '/storage/emulated/0', after).catch(report);
  const add = (name, filename) => {
    const button = document.createElement('button'); button.innerHTML = '<svg><use href="#i-folder"/></svg>';
    const label = document.createElement('span'); label.textContent = name; button.append(label); button.onclick = () => openDirectoryBrowser(mode, filename).catch(report); $('directory-list').append(button);
  };
  if (result.parent) add('.. 上一级', result.parent);
  for (const directory of result.directories) add(directory.name, directory.path);
}
function syncPreferences() {
  const p = state.preferences;
  $('model-input').value = p.model; $('effort-input').value = p.effort; $('approval-input').value = p.approval; $('sandbox-input').value = p.sandbox;
  $('model-input').placeholder = state.activeProvider ? '接口默认：' + state.activeProvider.model : '使用核心默认模型';
  $('model-label').textContent = p.model || state.activeProvider?.model || '默认模型';
  $('policy-label').textContent = ({ 'on-request': '按需审批', untrusted: '谨慎审批', never: '无需审批' }[p.approval] || p.approval) + ' · ' + ({ 'workspace-write': '项目内写入', 'read-only': '只读', 'danger-full-access': '完整访问' }[p.sandbox] || p.sandbox);
}
function syncPresentation(value){
 try{
  const available=typeof window.Native?.presentationSettings==='function';
  const settings=value||(available?JSON.parse(Native.presentationSettings()):{overlayEnabled:false,completionSound:true});
  $('overlay-enabled').checked=Boolean(settings.overlayEnabled);$('completion-sound').checked=settings.completionSound!==false;
  $('overlay-enabled').disabled=!available;$('completion-sound').disabled=!available;
   const screenAvailable=typeof window.Native?.setScreenOption==='function';
   for(const[id,key,defaultValue]of [['capsule-fixed','capsuleFixed',true],['native-capsule','nativeCapsule',true],['keep-screen-on','keepScreenOn',false],['auto-lock','autoLock',false],['dark-standby','darkStandby',false]]){
    $(id).checked=settings[key]===undefined?defaultValue:Boolean(settings[key]);$(id).disabled=!screenAvailable;
   }
   const nativeReady=settings.nativeCapsule!==false&&settings.nativeCapsuleSupported&&settings.nativeCapsulePermission==='granted'&&settings.notificationsEnabled!==false&&settings.nativeCapsuleChannelEnabled!==false;
   $('overlay-permission').textContent=!available?'请安装新版 Codex-mobile，以使用悬浮窗和完成提醒。':settings.overlayEnabled?(nativeReady?'系统原生通知优先，备用自绘悬浮窗暂不显示。':settings.overlayPermission?'自绘备用窗已开启；单击展开当前步骤，再次单击缩小；双击返回 App。'+(settings.capsuleFixed!==false?'固定在顶部。':'可拖动调整位置。'):'等待系统授权；点击下方按钮允许显示在其他应用上层。'):'默认关闭；这是自绘备用窗，首次开启需允许显示在其他应用上层。';
  $('overlay-permission-button').classList.toggle('hidden',!available||!settings.overlayEnabled||Boolean(settings.overlayPermission));
   $('notification-hint').textContent=settings.notificationsEnabled===false?'系统通知未开启，提示音将不可用；请在下方开启通知权限。':'提示音遵循系统音量、通知渠道、静音与勿扰设置。';
   let nativeHint='当前系统未检测到原生胶囊接口，任务仍使用普通系统通知。';
   if(settings.nativeCapsuleSupported){
      const platform=settings.nativeCapsulePlatform==='xiaomi'?'已检测到设备支持的原生任务通知协议。':'已接入 Android 原生实时通知。';
      nativeHint=platform+(settings.nativeCapsulePermission==='granted'?'系统权限已允许，实际展示由系统通知设置和设备策略决定。':settings.nativeCapsulePermission==='denied'?'系统权限尚未允许本应用使用原生任务通知，请检查下方系统设置。':settings.nativeCapsulePermission==='unknown'?'尚未确认本应用的系统权限；请在下方系统设置中查看。':'是否显示原生任务通知由系统权限、通知设置和设备策略决定。');
   }
   if(settings.notificationsEnabled===false)nativeHint='系统通知未开启，暂不能显示原生胶囊；请先打开本应用通知权限。';
   else if(settings.nativeCapsuleChannelEnabled===false)nativeHint='「任务实时进度」通知渠道已关闭或最小化，请在系统通知设置中调整后再使用原生胶囊。';
   $('native-capsule-hint').textContent=nativeHint;
   $('native-capsule-settings').disabled=!window.Native?.nativeNotificationSettings&&!window.Native?.notificationSettings;
    $('lock-permission-status').textContent=!screenAvailable?'请安装新版 Codex-mobile 以使用屏幕控制。':settings.lockPermission?'锁屏权限已授权；开启后任务运行期间保持前台屏幕点亮，结束后等待系统熄屏时间再锁屏。电源键可随时手动锁屏。系统锁屏后可能需要 PIN、图案或密码解锁。':'自动锁屏与暗屏挂机需要系统锁屏权限；未授权时相关开关保持关闭。锁屏后可能需要 PIN、图案或密码解锁。';
   $('lock-permission-button').classList.toggle('hidden',Boolean(settings.lockPermission));$('lock-permission-button').disabled=!screenAvailable;
   $('lock-permission-revoke').classList.toggle('hidden',!settings.lockPermission);
   $('screen-message').textContent=settings.screenMessage||'';$('screen-message').classList.toggle('hidden',!settings.screenMessage);
 }catch(error){report(error);}
}
async function chooseModel() {
  if (!requireCore()) return;
  if (state.activeProvider) return chooseProviderModel();
  const result = await rpc('model/list', { limit: 100 });
  const list = document.createElement('div');
  const add = (model, name, description) => {
    const button = document.createElement('button'); button.className = 'modal-option';
    const strong = document.createElement('span'); strong.textContent = name;
    const small = document.createElement('small'); small.textContent = description;
    button.append(strong, small); button.onclick = () => { state.preferences.model = model; store('preferences', state.preferences); syncPreferences(); closeModal(); };
    list.append(button);
  };
  add('', '使用默认模型', '跟随 Codex 核心配置');
  for (const model of result.data || []) add(model.model || model.id, model.displayName || model.model || model.id, model.description || '');
  add(state.preferences.model, '手动填写模型名称', '在设置 → 会话偏好中填写自定义服务商的模型');
  list.lastElementChild.onclick = () => { closeModal(); showView('settings'); $('model-input').focus(); };
  modal('选择模型', list);
}

function applyProviderChange(selected, revision) {
  if (revision <= state.appliedProviderRevision) return;
  state.appliedProviderRevision = revision;
  state.activeProvider = selected || null;
  state.thread = null; state.threadId = null; store('activeThread', null);
  state.preferences.model = ''; store('preferences', state.preferences);
  clearMessages(); busy(false); syncPreferences();
}
async function loadProviders(data = null, changed = false) {
  data = data || await api('/providers');
  if (!Array.isArray(data.providers) || !Number.isSafeInteger(data.revision)) throw new Error('请启动新版核心服务后再添加接口');
  if (data.revision < state.appliedProviderRevision) return;
  const selected = data.providers.find(p => p.id === data.activeId) || null;
  const activeChanged = state.providerState && state.providerState.activeId !== data.activeId;
  if (changed || activeChanged) applyProviderChange(selected, data.revision);
  state.appliedProviderRevision = data.revision;
  state.providerState = data; state.activeProvider = selected;
  syncPreferences(); renderProviders();
}
function renderProviders() {
  const data = state.providerState;
  $('provider-current').textContent = '当前：' + (state.activeProvider?.name || '跟随 Codex 配置');
  $('provider-default').disabled = !data?.activeId;
  $('provider-list').replaceChildren();
  if (!data?.providers.length) {
    $('provider-list').innerHTML = '<p class="provider-empty">还没有第三方接口，点击「＋ 添加」开始。</p>'; return;
  }
  for (const p of data.providers) {
    const row = document.createElement('div'); row.className = 'provider-row' + (p.id === data.activeId ? ' selected' : '');
    const heading = document.createElement('div'); heading.className = 'provider-row-title';
    const name = document.createElement('strong'); name.textContent = p.name; heading.append(name);
    if (p.id === data.activeId) { const badge = document.createElement('span'); badge.className = 'pill'; badge.textContent = '使用中'; heading.append(badge); }
    const url = document.createElement('div'); url.className = 'provider-url'; url.textContent = p.baseUrl;
    const model = document.createElement('div'); model.className = 'provider-meta'; model.textContent = p.model + ' · ' + (p.hasKey ? 'Key 已保存' : '未设置 Key');
    const actions = document.createElement('div'); actions.className = 'button-row';
    const use = document.createElement('button'); use.className = 'outline-button'; use.textContent = '使用'; use.disabled = p.id === data.activeId;
    use.onclick = () => activateProvider(p.id).catch(report);
    const edit = document.createElement('button'); edit.className = 'text-button'; edit.textContent = '编辑'; edit.onclick = () => providerForm(p).catch(report);
    const remove = document.createElement('button'); remove.className = 'text-button danger'; remove.textContent = '删除'; remove.onclick = async () => {
      if (!confirm('删除「' + p.name + '」及其保存的 Key？')) return;
      try { const result = await api('/providers/delete', { id: p.id, revision: state.providerState.revision }); await loadProviders(result, true); toast('接口已删除'); }
      catch (error) { report(error); }
    };
    actions.append(use, edit, remove); row.append(heading, url, model, actions); $('provider-list').append(row);
  }
}
async function activateProvider(id) {
  if (!requireCore()) return;
  if (state.runningThreads.size) throw new Error('有会话正在执行；可以先添加并保存接口，待运行任务完成后再手动切换使用。');
  const result = await api('/providers/activate', { id, revision: state.providerState.revision });
  await loadProviders(result, true); toast(id ? '已切换接口，新会话将使用此接口' : '已切换到 Codex 原有配置');
}
async function providerForm(profile = null, after = null) {
  if (!requireCore()) return;
  if (!state.providerState) await loadProviders();
  const revision = state.providerState.revision;
  let models = profile?.models ? [...profile.models] : [];
  let reading = false;
  const form = document.createElement('div'); form.className = 'provider-form';
  form.innerHTML = '<label>接口名称<input id="provider-name" placeholder="例如：我的模型服务" maxlength="80"></label>' +
    '<label>API 基础地址<input id="provider-url" type="url" inputmode="url" autocapitalize="off" spellcheck="false" placeholder="https://api.example.com/v1"></label>' +
    '<p class="fine-print">填写服务商提供的基础地址。支持 Responses 协议；粘贴以 /responses 结尾的地址也会自动识别。</p>' +
    '<label>API Key<input id="provider-key" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="填写服务商提供的 Key，可留空"></label>' +
    (profile?.hasKey ? '<label class="checkbox-label"><input type="checkbox" id="provider-clear-key">清除已保存的 Key</label>' : '') +
    '<label>默认模型<input id="provider-model" autocapitalize="off" spellcheck="false" placeholder="填写服务商提供的模型 ID" maxlength="200"></label>' +
    '<div class="provider-model-reader"><button id="provider-read-models" class="outline-button">读取模型列表</button><span id="provider-model-hint">也可直接填写模型名称</span></div>' +
    '<select id="provider-model-select" aria-label="选择接口模型" class="hidden"></select>' +
    '<p class="fine-print">保存的 Key 由本机服务保管。编辑时留空可保留原 Key。</p>';
  const payload = activate => {
    const key = $('provider-key').value.trim();
    const value = { id: profile?.id, revision, name: $('provider-name').value.trim(), baseUrl: $('provider-url').value.trim(),
      model: $('provider-model').value.trim(), clearKey: Boolean($('provider-clear-key')?.checked), models, activate };
    if (key || !profile) value.apiKey = key;
    return value;
  };
  const save = async activate => {
    if (reading) throw new Error('请等待模型列表读取完成');
    const value = payload(activate);
    if (!value.name || !value.baseUrl || !value.model) throw new Error('请填写接口名称、API 地址和默认模型');
    const previousActiveId = state.providerState.activeId;
    const result = await api('/providers/save', value);
    $('provider-key').value = ''; state.editorDirty = false; closeModal(true);
    const activeChanged = activate || result.activeId !== previousActiveId || profile?.id === previousActiveId;
    await loadProviders(result, activeChanged);
    if (after) after();
    toast(activate ? '接口已保存并启用，可以开始新会话' : '接口已保存，未启用；需要时可在列表中手动点击「使用」');
  };
  if (!modal(profile ? '编辑模型接口' : '添加模型接口', form, [
    { label: '仅保存', run: () => save(false) }, { label: '保存并使用', style: 'accent-button', run: () => save(true) }
  ])) return;
  $('provider-name').value = profile?.name || '';
  $('provider-url').value = profile?.baseUrl || '';
  $('provider-model').value = profile?.model || '';
  if (profile?.hasKey) $('provider-key').placeholder = '已保存，留空保留；输入新 Key 可替换';
  const renderModels = () => {
    const select = $('provider-model-select'); select.replaceChildren();
    const placeholder = document.createElement('option'); placeholder.value = ''; placeholder.textContent = '从模型列表中选择…'; select.append(placeholder);
    for (const id of models) { const option = document.createElement('option'); option.value = id; option.textContent = id; select.append(option); }
    select.classList.toggle('hidden', !models.length);
    $('provider-model-hint').textContent = models.length ? models.length + ' 个可选模型' : '也可直接填写模型名称';
  };
  renderModels();
  $('provider-model-select').onchange = event => { if (event.target.value) { $('provider-model').value = event.target.value; state.editorDirty = true; } };
  form.addEventListener('input', event => {
    state.editorDirty = true;
    if (['provider-url', 'provider-key', 'provider-clear-key'].includes(event.target.id)) { models = []; renderModels(); }
  });
  $('provider-read-models').onclick = async () => {
    const button = $('provider-read-models'); button.disabled = true; button.textContent = '读取中…'; reading = true;
    const value = payload(false);
    try {
      const result = await api('/providers/models', value);
      if (form.isConnected && !$('modal').classList.contains('hidden') && value.baseUrl === $('provider-url')?.value.trim() &&
          (value.apiKey || '') === ($('provider-key')?.value.trim() || '') && value.clearKey === Boolean($('provider-clear-key')?.checked)) {
        models = result.models; $('provider-url').value = result.baseUrl; renderModels();
        if (!$('provider-model').value) $('provider-model').value = models[0];
        state.editorDirty = true; toast('已读取模型列表；对话时将使用 Responses 接口');
      }
    } catch (error) { report(error); }
    finally { reading = false; button.disabled = false; button.textContent = '读取模型列表'; }
  };
}
function chooseProviderModel() {
  const profile = state.activeProvider;
  const models = state.providerModels.get(profile.id) || profile.models || [];
  const list = document.createElement('div');
  const add = (model, name, description, action) => {
    const button = document.createElement('button'); button.className = 'modal-option';
    const title = document.createElement('span'); title.textContent = name;
    const small = document.createElement('small'); small.textContent = description; button.append(title, small);
    button.onclick = action || (() => { state.preferences.model = model; store('preferences', state.preferences); syncPreferences(); closeModal(); }); list.append(button);
  };
  add('', '接口默认模型 · ' + profile.model, profile.name);
  for (const model of [...new Set([profile.model, ...models])]) add(model, model, profile.name);
  add('', '读取接口模型列表', '从当前服务商获取可选模型', async () => {
    try { const result = await api('/providers/models', { id: profile.id }); state.providerModels.set(profile.id, result.models); chooseProviderModel(); }
    catch (error) { report(error); }
  });
  add('', '手动填写其他模型', '在会话偏好中输入模型 ID', () => { closeModal(); showView('settings'); $('model-input').focus(); });
  modal('选择模型 · ' + profile.name, list);
}
async function editConfig() {
  if (!requireCore()) return;
  if (state.sending) throw new Error('请先停止任务，再修改核心配置');
  const config = await api('/config');
  const editor = document.createElement('textarea'); editor.className = 'editor'; editor.value = config.text; editor.spellcheck = false;
  if (!modal('config.toml', editor, [
    { label: '重新加载', run: async () => { if (state.editorDirty && !confirm('放弃当前编辑并重新加载？')) return; closeModal(true); await editConfig(); } },
    { label: '保存并重载核心', style: 'accent-button', run: async () => {
      const result = await api('/config', { text: editor.value, hash: config.hash }); config.hash = result.hash;
      state.editorDirty = false; closeModal(true); state.thread = null; state.threadId = null; store('activeThread', null); clearMessages(); toast('配置已保存，原配置已备份');
    } }
  ])) return;
  editor.oninput = () => { state.editorDirty = true; };
}
function finishOnboarding() {
  store('onboardingComplete', true); closeModal(true); toast('首次设置完成，可以开始使用');
}
function showOnboarding(step = 0) {
  if (!state.connected) return;
  if (step === 0) {
    modal('欢迎使用 Codex-mobile', '<p>首次使用需要完成三项设置：</p><ol><li>确认项目和文件目录权限</li><li>填写模型服务地址、Key 和模型名</li><li>开始第一个会话</li></ol><p class="fine-print">这些设置以后都可以在「设置」中修改。</p>', [
      { label: '开始设置', style: 'accent-button', run: () => { closeModal(true); showOnboarding(1); } }
    ]);
    return;
  }
  if (step === 1) {
    let storage = {};
    try { storage = JSON.parse(Native.deviceInfo?.() || '{}'); } catch { /* older host */ }
    const permissionHint = storage.storage ? '<p class="fine-print">✓ App 文件访问权限已授权。</p>' : '<p class="fine-print">请先授权 App 访问手机文件。Android 会打开系统设置，授权后返回本向导，再继续选择目录。</p>';
    modal('授权 App 文件访问', '<p>为了让 Codex 读取手机中的项目文件，需要先允许本 App 访问设备文件。</p>' + permissionHint, [
      { label: '授权 App 文件权限', style: 'accent-button', run: () => { Native.storagePermissions(); } },
      { label: '已授权，继续', run: () => { closeModal(true); showOnboarding(2); } },
      { label: '暂时跳过', run: () => { closeModal(true); showOnboarding(2); } }
    ]);
    return;
  }
  if (step === 2) {
    modal('设置项目与目录权限', '<p>当前项目：<strong>' + esc(lastPathPart(state.status.workspace)) + '</strong></p><p>选择项目目录后，Codex 才能读取其中的文件。建议选择你的项目目录，并允许写入。</p>', [
      { label: '选择项目目录', run: () => { closeModal(true); openDirectoryBrowser('workspace', state.status.workspace, () => showOnboarding(3)).catch(report); } },
      { label: '授权其他目录', style: 'accent-button', run: () => { closeModal(true); openDirectoryBrowser('access', state.status.workspace, () => showOnboarding(3)).catch(report); } },
      { label: '暂时跳过', run: () => { closeModal(true); showOnboarding(3); } }
    ]);
    return;
  }
  if (!state.status?.providerManagement) { finishOnboarding(); return; }
    modal('设置模型地址、Key 和模型名', '<p>请在下一步一次填写以下三项：</p><ul><li>模型 API 地址，例如 <code>https://api.example.com/v1</code></li><li>API Key</li><li>模型名，例如 <code>gpt-4o</code></li></ul><p class="fine-print">保存后会立即作为新会话的当前模型接口。也可以先跳过，稍后在设置中添加。</p>', [
    { label: '填写模型接口', style: 'accent-button', run: () => { closeModal(true); providerForm(null, finishOnboarding).catch(report); } },
    { label: '暂时跳过', run: finishOnboarding }
  ]);
}
function setupGuide() {
  modal('独立运行环境', '<p>Codex、Node.js/npm、Bash、Git、ripgrep、Python 和常用文件工具已随 APK 提供，无需安装 Termux。</p><p>现已内置官方 Termux 基础软件包环境。缺少依赖时，Codex 可直接运行 pkg install -y 包名；也可在下方安装、搜索和更新软件包。包数据库与安装目录跨会话和 App 更新保留。</p><p>首次启动会解压内置数据，建议保留至少 2 GB 空间；编译器和大型依赖需要更多空间。点击「启动并连接」，然后在「模型接口」中添加服务地址、Key 和模型。</p><p>项目、账号和会话保存在本 App 私有目录。旧 Termux 中的内容不会自动导入；可通过系统文件选择器上传项目文件。</p><p>访问手机共享目录时，请授予本 App 文件访问权限。其他 App 私有目录和需要 root/外部 Android 插件的功能仍受系统限制。Codex 核心随完整 APK 更新。</p>', [
    { label: '文件访问权限', run: () => Native.storagePermissions() }, { label: '启动并连接', style: 'accent-button', run: async () => { closeModal(); await connect(); } }
  ]);
}
function packageCommand(action) {
  if(!requireCore())return;
  if(!state.status?.packages)throw new Error('请升级并重启 App，以启用软件包环境');
  const names=$('package-names').value.trim().split(/\s+/).filter(Boolean);
  if(!names.length)throw new Error('请输入软件包名称');
  if(names.some(name=>! /^[a-z0-9][a-z0-9+.-]*$/.test(name)))throw new Error('软件包名称只支持小写字母、数字及 + . -');
  return startTerminal([], 'shell', 'pkg '+action+(action==='install'?' -y':'')+' '+names.join(' '));
}
document.querySelectorAll('.bottom-nav button').forEach(button => button.onclick = () => showView(button.dataset.view));
document.querySelectorAll('#quick-prompts button').forEach(button => button.onclick = () => { $('prompt').value = button.dataset.prompt; $('prompt').dispatchEvent(new Event('input')); $('prompt').focus(); });
document.querySelectorAll('.extra-keys button').forEach(button => button.onclick = () => {
  const session = state.terminals.get(state.terminalId); if (!session) return;
  const data = JSON.parse('"' + button.dataset.key + '"');
  session.input = session.input.then(() => api('/terminal/input', { id: session.id, data })).catch(report); session.terminal.focus();
});
$('messages').addEventListener('click', event => {
  if (event.target.classList.contains('copy-code')) Native.copy(event.target.closest('.code-block').querySelector('pre').textContent);
  const link = event.target.closest('[data-file-path]');
  if (link) api('/file/info?path=' + encodeURIComponent(link.dataset.filePath)).then(fileDetails).catch(report);
});
$('messages').addEventListener('scroll', () => { syncRange($('messages'), $('messages-progress')); revealChatScrollbar(); }, { passive: true });
$('messages-progress').addEventListener('input', () => {
  revealChatScrollbar();
  const box = $('messages');
  box.scrollTop = Math.max(0, box.scrollHeight - box.clientHeight) * Number($('messages-progress').value) / 1000;
});
on('messages-top', () => scrollEdge($('messages'), 'top')); on('messages-bottom', () => scrollEdge($('messages'), 'bottom'));
on('chat-display-toggle', () => setChatDisplay(state.chatDisplay === 'raw' ? 'organized' : 'raw'));
on('export-thread-button', exportThread);
$('prompt').addEventListener('input', () => { $('prompt').style.height = 'auto'; $('prompt').style.height = Math.min($('prompt').scrollHeight, 150) + 'px'; });
$('prompt').addEventListener('keydown', event => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); sendPrompt().catch(report); } });
on('send-button', sendPrompt);
on('new-thread-button', newThread); on('drawer-new', newThread);
on('thread-name-button', () => renameThread());
on('history-button', () => loadHistory()); on('history-close', () => drawer(false)); on('drawer-shade', () => drawer(false));
on('history-more', () => loadHistory(true));
on('history-active', () => { state.archived = false; $('history-active').classList.add('active'); $('history-archived').classList.remove('active'); return loadHistory(); });
on('history-archived', () => { state.archived = true; $('history-archived').classList.add('active'); $('history-active').classList.remove('active'); return loadHistory(); });
on('workspace-button', workspacePicker); on('connection-button', () => { showView('settings'); });
on('connect-button', () => connect());
on('interrupt-button', async () => {
  if (!state.threadId || !state.turnId) throw new Error('任务正在启动，请稍后重试');
  await rpc('turn/interrupt', { threadId: state.threadId, turnId: state.turnId });
});
on('terminal-new', () => startTerminal()); on('terminal-shell', () => startTerminal([], 'shell'));
on('attach-button', uploadMenu); on('model-button', chooseModel);
on('files-refresh', async () => { if (requireCore()) { await loadFiles(state.filesPath); await loadArtifacts(); await loadAccess(); } }); on('files-path', fileLocations); on('file-new', createFile);
on('file-upload', () => { if (requireCore()) Native.pickFiles(false); }); on('file-locations', fileLocations);
on('access-add', () => openDirectoryBrowser('access')); on('access-system', () => { if (requireCore()) Native.pickDirectory(); });
on('termux-permissions', () => Native.storagePermissions());
on('document-tools', () => modal('文档与压缩工具', '<p>内置 ZIP、tar、gzip、bzip2、xz 工具，以及 DOCX、XLSX、PPTX、ODF、EPUB 文字提取。文件可原样上传和下载。</p><p>PDF 文字可使用 pkg install -y poppler；扫描件可按需安装 tesseract。也可使用 Python/npm 安装文档处理库。</p>',[{label:'安装 PDF 文字工具',run:async()=>{closeModal();await startTerminal([], 'shell', 'pkg install -y poppler');}}]));
on('preferences-save', () => {
  state.preferences = { model: $('model-input').value.trim(), effort: $('effort-input').value, approval: $('approval-input').value, sandbox: $('sandbox-input').value };
  store('preferences', state.preferences); syncPreferences(); toast('偏好已保存，新会话生效');
});
on('config-button', editConfig);
$('overlay-enabled').addEventListener('change',()=>{try{Native.setOverlayEnabled($('overlay-enabled').checked);}catch(error){syncPresentation();report(error);}});
$('completion-sound').addEventListener('change',()=>{try{Native.setCompletionSound($('completion-sound').checked);}catch(error){syncPresentation();report(error);}});
for(const[id,key]of [['capsule-fixed','capsuleFixed'],['native-capsule','nativeCapsule'],['keep-screen-on','keepScreenOn'],['auto-lock','autoLock'],['dark-standby','darkStandby']])$(id).addEventListener('change',()=>{try{Native.setScreenOption(key,$(id).checked);}catch(error){syncPresentation();report(error);}});
on('lock-permission-button',()=>Native.requestLockPermission());on('lock-permission-revoke',()=>Native.revokeLockPermission());
on('notification-settings',()=>{if(Native.notificationSettings)Native.notificationSettings();else toast('请在系统设置中打开本 App 的通知权限');});
on('native-capsule-settings',()=>{if(Native.nativeNotificationSettings)Native.nativeNotificationSettings();else if(Native.notificationSettings)Native.notificationSettings();else toast('请在系统设置中查看本 App 的通知权限');});
on('overlay-permission-button',()=>Native.setOverlayEnabled(true));
on('provider-add', () => providerForm());
on('provider-default', () => activateProvider(null));
on('login-button', () => startTerminal(['login', '--device-auth']));
on('apikey-button', () => {
  if (!requireCore()) return;
  modal('使用 OpenAI API Key', '<p>由内置 Codex 核心在本 App 私有目录保存认证。第三方服务可在「模型接口」中添加地址和 Key。</p><input id="api-key-input" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="输入 API Key">', [
    { label: '保存认证', style: 'accent-button', run: async () => {
      const key = $('api-key-input').value.trim(); if (!key) throw new Error('请输入 API Key');
      await rpc('account/login/start', { type: 'apiKey', apiKey: key });
      $('api-key-input').value = ''; closeModal(true); toast('认证已交由 Codex 核心保存');
    } }
  ]);
});
on('login-status-button', () => startTerminal(['login', 'status']));
on('logout-button', () => { if (confirm('退出本 App 中的 Codex 账号？')) return startTerminal(['logout']); });
on('setup-guide', setupGuide); on('open-termux', () => startTerminal([], 'shell'));
on('install-core', () => { if (!state.connected) return setupGuide(); return startTerminal([], 'shell', 'codex --version; node --version; npm --version; python3 --version; git --version; rg --version'); });
on('install-git', () => startTerminal([], 'shell', 'git --version; git --exec-path'));
on('package-install',()=>packageCommand('install'));on('package-search',()=>packageCommand('search'));
on('package-update',()=>startTerminal([], 'shell', 'pkg update'));
on('package-upgrade',()=>startTerminal([], 'shell', 'pkg upgrade'));
on('package-list',()=>startTerminal([], 'shell', 'pkg list-installed'));
on('package-sources',()=>startTerminal([], 'shell', 'termux-change-repo'));
on('storage-access', () => Native.storagePermissions());
on('doctor-button', () => startTerminal(['doctor']));
on('modal-close', () => closeModal());
on('licenses-button', () => modal('开源许可与说明', '<p>本 App 是社区集成应用，内置 Codex Android 中文构建，与 OpenAI 及原项目作者无隶属关系。</p><p>核心：OpenAI Codex / DioNanos codex-termux / @sgwany 中文构建，Apache-2.0。终端：xterm.js 5.5.0 与 addon-fit 0.10.0，MIT。</p><p>同时捆绑 Node.js/npm、Python、Git、Bash、GNU 工具及其依赖，各自许可随运行时保存在 $PREFIX/licenses。完整组件及来源见源码包中的第三方声明。</p><p>在线功能需要相应服务的账号、网络与模型支持。实验功能和 Android 平台限制同样适用。</p>', [{ label: '查看核心项目', run: () => Native.openUrl('https://github.com/DioNanos/codex-termux') }]));
window.handleBack = () => {
  if (!$('modal').classList.contains('hidden')) { closeModal(); return; }
  if ($('history-drawer').classList.contains('open')) { drawer(false); return; }
  if (state.view !== 'chat') { showView('chat'); return; }
  if (state.sending) { toast('任务正在执行，可点击「停止」中断'); return; }
  toast('按系统 Home 键可在后台保留任务');
};
function resizeViewport() {
  document.documentElement.style.setProperty('--app-height', Math.floor(window.visualViewport?.height || window.innerHeight) + 'px');
  clearTimeout(resizeViewport.timer); resizeViewport.timer = setTimeout(fitTerminal, 180);
}
window.visualViewport?.addEventListener('resize', resizeViewport); window.addEventListener('resize', resizeViewport);
document.addEventListener('visibilitychange', () => { if(!document.hidden)syncPresentation();if (!document.hidden && state.connected) { updateStatus().then(showNextApproval).catch(() => setConnected(false)); fitTerminal(); } });
setChatDisplay(state.chatDisplay); syncPreferences(); syncPresentation(); resizeViewport(); renderTerminalTabs();
connect();
