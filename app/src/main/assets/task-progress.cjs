'use strict';
const crypto = require('node:crypto');
const LABELS = {
  analyzing: '分析任务中', thinking: '思考中', webSearch: '网络搜索中', webRead: '阅读网页中', webFind: '网页查找中',
  executing: '执行命令中', reading: '读取文件中', browsing: '浏览目录中', codeSearch: '搜索代码中', writing: '编写文件中',
  commentary: '说明进展中', replying: '输出回复中', tool: '调用工具中', planning: '规划任务中',
  imageView: '查看图片中', imageGeneration: '生成图片中', collaboration: '协作处理中', compacting: '整理上下文中',
  waiting: '等待你的确认', resuming: '继续执行中', terminal: '终端执行中', processing: '处理中'
};
const ITEM_STAGES = {
  reasoning: 'thinking', fileChange: 'writing', mcpToolCall: 'tool', dynamicToolCall: 'tool', plan: 'planning',
  imageView: 'imageView', imageGeneration: 'imageGeneration', collabAgentToolCall: 'collaboration',
  subAgentActivity: 'collaboration', contextCompaction: 'compacting'
};
function itemStage(item) {
  if (item.type === 'webSearch') return ({ openPage: 'webRead', findInPage: 'webFind' })[item.action?.type] || 'webSearch';
  if (item.type === 'commandExecution') {
    const actions = item.commandActions;
    if (Array.isArray(actions) && actions.length) {
      if (actions.every(action => action.type === 'read')) return 'reading';
      if (actions.every(action => action.type === 'listFiles')) return 'browsing';
      if (actions.every(action => ['read', 'listFiles', 'search'].includes(action.type)) && actions.some(action => action.type === 'search')) return 'codeSearch';
    }
    return 'executing';
  }
  if (item.type === 'agentMessage') return item.phase === 'commentary' ? 'commentary' : 'replying';
  return ITEM_STAGES[item.type] || 'processing';
}
function planSteps(plan) {
  if (!Array.isArray(plan)) return [];
  return plan.map(entry => ({
    title: String(typeof entry === 'string' ? entry : entry?.step || entry?.title || entry?.text || '').trim(),
    status: typeof entry === 'object' && entry?.status || 'pending'
  })).filter(entry => entry.title);
}
function parsedPlanText(text) {
  return String(text || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(line => {
    const match = line.match(/^(?:(?:[-*]|\d+[.)])\s*)?(?:\[([ xX>~]?)\]\s*)?(.+)$/);
    if (!match) return null;
    const mark = (match[1] || '').toLowerCase();
    return { title: match[2].trim(), status: mark === 'x' ? 'completed' : mark === '>' || mark === '~' ? 'inProgress' : 'pending' };
  }).filter(entry => entry?.title);
}
class TaskProgress {
  constructor(clock = Date.now) {
    this.clock = clock; this.instance = crypto.randomUUID(); this.active = new Map(); this.finished = [];
    this.sequence = 0; this.seen = new Set(); this.approvals = new Map();
  }
  key(thread, id) { return String(thread || '') + ':' + String(id || ''); }
  setStage(task, stage) { task.stage = stage; this.refreshLabel(task); }
  refreshLabel(task) {
    if (task.todo?.total) {
      const suffix = task.waiting ? ' · 等待确认' : '';
      task.label = 'Todo ' + (task.todo.index + 1) + '/' + task.todo.total + ' · ' + task.todo.title + suffix;
    } else task.label = LABELS[task.stage] || LABELS.processing;
  }
  start(key, kind = 'chat', stage = 'analyzing') {
    if (this.seen.has(key) || this.active.has(key)) return;
    const now = this.clock(), task = { id: key, kind, stage, label: LABELS[stage], startedAt: now, updatedAt: now, waiting: false, items: new Map(), itemOrder: 0, plan: [], planItems: new Map(), todo: null };
    this.active.set(key, task);
  }
  complete(key, status = 'completed') {
    const task = this.active.get(key); if (!task) return;
    this.active.delete(key); this.seen.add(key);
    if (this.seen.size > 512) this.seen.delete(this.seen.values().next().value);
    for (const [id, target] of this.approvals) if (target === key) this.approvals.delete(id);
    this.finished.push({ id: key, sequence: ++this.sequence, status, manualStop: Boolean(task.manualStop), startedAt: task.startedAt, finishedAt: this.clock() });
    if (this.finished.length > 32) this.finished.shift();
  }
  restoreStage(task, fallback = 'thinking') {
    let latest;
    for (const item of task.items.values()) if (item.active && (!latest || item.order > latest.order)) latest = item;
    this.setStage(task, latest ? latest.stage : fallback);
  }
  updatePlan(task, plan) {
    const steps = planSteps(plan);
    if (!steps.length) return;
    task.plan = steps;
    const active = steps.findIndex(step => step.status === 'inProgress');
    const pending = steps.findIndex(step => step.status === 'pending');
    const index = active >= 0 ? active : pending;
    task.todo = index >= 0 ? { index, total: steps.length, title: steps[index].title, status: steps[index].status } : null;
    this.refreshLabel(task);
  }
  updateTextPlan(task, itemId, text, append = false, completed = false) {
    const id = itemId || 'default';
    let item = task.planItems.get(id);
    if (!item) { item = { text: '', completed: false }; task.planItems.set(id, item); task.planItemId = id; }
    if (append && item.completed) return;
    item.text = append ? item.text + (text || '') : text || '';
    item.completed = item.completed || completed;
    if (task.planItemId === id) this.updatePlan(task, parsedPlanText(item.text));
  }
  recordItem(task, id, patch, completed = false, started = false) {
    const previous = id == null ? null : task.items.get(id);
    const item = { ...previous, ...patch };
    item.stage = itemStage(item);
    item.order = previous?.order ?? ++task.itemOrder;
    item.active = completed ? false : previous?.active ?? true;
    if (started) item.active = !['completed', 'failed', 'declined'].includes(patch.status);
    if (id != null) {
      task.items.set(id, item);
      if (task.items.size > 128) {
        const old = [...task.items].find(([key, value]) => key !== id && !value.active);
        task.items.delete(old ? old[0] : task.items.keys().next().value);
      }
    }
    const stale = item.order < task.itemOrder && item.active === false && !completed;
    if (task.waiting || stale) return;
    if (completed) this.restoreStage(task, item.stage === 'replying' ? 'replying' : 'thinking');
    else this.restoreStage(task, item.stage);
  }
  receive(message) {
    const p = message.params || {}, key = this.key(p.threadId, p.turn?.id || p.turnId);
    if (message.method === 'turn/started') this.start(key);
    if (message.method === 'turn/completed') { this.complete(key, p.turn?.status || 'completed'); return; }
    if (message.method === 'bridge/coreExited') { for (const task of [...this.active.values()]) if (task.kind === 'chat') this.complete(task.id, 'failed'); return; }
    const exactTurn = p.turn?.id || p.turnId;
    const matches = exactTurn || !p.threadId ? [] : [...this.active.values()].filter(task => task.kind === 'chat' && task.id.startsWith(String(p.threadId) + ':'));
    const task = this.active.get(key) || (matches.length === 1 ? matches[0] : null);
    if (!task) return;
    if (message.method === 'turn/plan/updated') { this.updatePlan(task, p.plan); task.updatedAt = this.clock(); return; }
    if (message.method === 'item/plan/delta') {
      this.updateTextPlan(task, p.itemId, p.delta, true); task.updatedAt = this.clock(); return;
    }
    if (message.id !== undefined) {
      this.approvals.set(String(message.id), task.id); task.waiting = true; this.setStage(task, 'waiting');
    } else if ((message.method === 'item/started' || message.method === 'item/completed') && p.item) {
      const item = p.item, patch = { type: item.type };
      if (item.type === 'plan') this.updateTextPlan(task, item.id, item.text, false, message.method === 'item/completed');
      if (item.phase) patch.phase = item.phase;
      if (item.status) patch.status = item.status;
      if (item.type === 'webSearch' && item.action?.type) patch.action = { type: item.action.type };
      if (Array.isArray(item.commandActions)) patch.commandActions = item.commandActions.map(action => ({ type: action.type }));
      this.recordItem(task, item.id, patch, message.method === 'item/completed', message.method === 'item/started');
    } else if (message.method === 'item/agentMessage/delta') this.recordItem(task, p.itemId, { type: 'agentMessage' });
    else if (message.method === 'item/commandExecution/outputDelta') this.recordItem(task, p.itemId, { type: 'commandExecution' });
    else if (/^item\/reasoning\//.test(message.method || '')) this.recordItem(task, p.itemId, { type: 'reasoning' });
    else if (message.method === 'item/fileChange/outputDelta') this.recordItem(task, p.itemId, { type: 'fileChange' });
    task.updatedAt = this.clock();
  }
  manualStop(key) { const task = this.active.get(key); if (task) task.manualStop = true; }
  interrupt(threadId, turnId) {
    if (turnId) this.manualStop(this.key(threadId, turnId));
    else for (const task of this.active.values()) if (task.kind === 'chat' && task.id.startsWith(String(threadId) + ':')) this.manualStop(task.id);
  }
  respond(id, result) {
    const key = this.approvals.get(String(id)); this.approvals.delete(String(id)); const task = this.active.get(key);
    if (task) {
      if (result?.decision === 'cancel') task.manualStop = true;
      task.waiting = [...this.approvals.values()].includes(key);
      if (task.waiting) this.setStage(task, 'waiting'); else this.restoreStage(task, 'resuming');
    }
  }
  terminal(event) {
    const key = 'terminal:' + event.id;
    if (event.type === 'started') this.start(key, 'command', 'terminal');
    else { if (event.stopped) this.manualStop(key); this.complete(key, event.stopped ? 'interrupted' : event.code === 0 ? 'completed' : 'failed'); }
  }
  snapshot() {
    const tasks = [...this.active.values()].sort((a, b) => Number(b.waiting) - Number(a.waiting) || a.startedAt - b.startedAt), task = tasks[0];
    return { instance: this.instance, sequence: this.sequence, active: tasks.length,
      current: task ? { id: task.id, kind: task.kind, stage: task.stage, label: task.label, todo: task.todo ? { ...task.todo } : null,
        startedAt: task.startedAt, updatedAt: task.updatedAt, waiting: task.waiting, manualStop: Boolean(task.manualStop) } : null,
      completions: this.finished.map(task => ({ ...task })) };
  }
}
module.exports = { TaskProgress };
