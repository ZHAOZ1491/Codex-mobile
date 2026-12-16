'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const assets = path.resolve(__dirname, '../app/src/main/assets');
const html = fs.readFileSync(path.join(assets, 'index.html'), 'utf8');
const script = fs.readFileSync(path.join(assets, 'app.js'), 'utf8');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function app(t, handler = () => undefined) {
  const dom = new JSDOM(html, { url: 'https://app.codex.local/index.html', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window, requests = [], exports = [];
  const providers = { revision: 0, activeId: null, providers: [] };
  w.confirm = () => true;
  w.Terminal = class {
    constructor() { this.cols = 80; this.rows = 24; }
    loadAddon(fit) { fit.terminal = this; } open() {} onData(fn) { this.data = fn; } focus() {} write() {} dispose() {}
    resize(cols, rows) { this.cols = cols; this.rows = rows; }
  };
  w.FitAddon = { FitAddon: class { proposeDimensions() { return { cols: 80, rows: 24 }; } } };
  w.Native = {
    request(id, method, route, text) {
      const body = JSON.parse(text); requests.push({ method, route, body });
      if (route.startsWith('/events')) return;
      let response = handler(route, body);
      if (response === undefined) {
        if (route === '/status') response = { app: 'codex-termux-app', version: '2.5.2', providerManagement: true, fileTransfer: true, packages:{manager:'apt',persistent:true,automaticInstall:true},
          providerRevision: providers.revision, activeProvider: providers.providers.find(p => p.id === providers.activeId) || null,
          pid: 42, eventCursor: 0, home: '/home/test', workspace: '/home/test/project', core: { version: '0.144.4' }, arch: 'arm64', gitInstalled: true, approvals: [], terminals: [] };
        else if (route === '/access') response = { roots: [], workspace: '/home/test/project', home: '/home/test', pdfText: false, maxUpload: 536870912 };
        else if (route === '/artifacts') response = { files: [] };
        else if (route.startsWith('/file/info?')) response = { path: '/home/test/project/hello.txt', name: 'hello.txt', text: true, writable: true, size: 12, mime: 'text/plain' };
        else if (route === '/providers') response = providers;
        else if (route === '/providers/save') {
          const previous = providers.providers.find(p => p.id === body.id);
          const profile = { id: body.id || 'provider-' + (providers.providers.length + 1), name: body.name,
            baseUrl: body.baseUrl, model: body.model, hasKey: !body.clearKey && Boolean(body.apiKey || previous?.hasKey), models: body.models || [] };
          providers.providers = [...providers.providers.filter(p => p.id !== profile.id), profile];
          providers.revision++; if (body.activate !== false) providers.activeId = profile.id;
          response = providers;
        } else if (route === '/providers/activate') { providers.activeId = body.id; providers.revision++; response = providers; }
        else if (route === '/providers/delete') {
          providers.providers = providers.providers.filter(p => p.id !== body.id);
          if (providers.activeId === body.id) providers.activeId = null;
          providers.revision++; response = providers;
        } else if (route === '/providers/models') response = { baseUrl: body.baseUrl || 'https://example.test/v1', models: ['thirdparty-a', 'thirdparty-b'] };
        else if (route === '/rpc') {
          if (body.method === 'thread/start') response = { thread: { id: 'thread-1', turns: [] } };
          else if (body.method === 'turn/start') response = { turn: { id: 'turn-1' } };
          else if (body.method === 'thread/list') response = { data: [{ id: 'thread-1', preview: '真实历史会话', cwd: '/home/test/project', updatedAt: 100 }], nextCursor: null };
          else if (body.method === 'thread/resume') response = { thread: { id: 'thread-1', cwd: '/home/test/project', turns: [{ id: 'turn-old', status: 'completed', items: [{ id: 'old-message', type: 'agentMessage', text: '历史内容' }] }] } };
          else if (body.method === 'model/list') response = { data: [{ id: 'model-1', model: 'test-model', displayName: '测试模型', description: 'A model' }] };
          else response = {};
        } else if (route.startsWith('/files?')) response = { path: '', entries: [{ name: 'hello.txt', path: 'hello.txt', directory: false }] };
        else if (route.startsWith('/file?')) response = { path: 'hello.txt', text: '文件内容', hash: 'hash-1' };
        else if (route === '/file') response = { hash: 'hash-2' };
        else if (route === '/terminal/start') response = { id: 'terminal-1' };
        else if (route.startsWith('/terminal/poll')) response = { cursor: 1, data: 'codex-cli', exit: 0 };
        else response = { ok: true };
      }
      queueMicrotask(() => w.nativeResponse(id, response?.error ? 409 : 200, JSON.stringify(response)));
    },
    startCore() {}, copy() {}, openUrl() {}, pickImage() {}, pickFiles() {}, pickDirectory() {}, downloadFile() {}, exportText(name, content) { exports.push({ name, content }); }, storagePermissions() {}
  };
  t.after(() => w.close()); w.eval(script + '\nwindow.__testHandleEvent = handleEvent; window.__testSetPendingThreadName = value => { state.pendingThreadName = value; }; window.__testOpenDirectoryBrowser = openDirectoryBrowser;'); await wait(15);
  // Every production session is named before its first turn. Give protocol-focused
  // tests a short name so they can exercise the turn without repeating the UI step.
  w.document.getElementById('thread-name-button').click(); await wait(1);
  w.document.getElementById('thread-name-input').value = '测试会话';
  w.document.querySelector('#modal-actions button').click(); await wait(5);
  return { w, requests, exports, click: async id => { w.document.getElementById(id).click(); await wait(15); } };
}

test('mobile navigation, connection status and single chat display switch are wired', async t => {
  const { w } = await app(t);
  assert.equal(w.document.getElementById('connection-label').textContent, '已连接');
  assert.equal(w.document.getElementById('workspace-label').textContent, 'project');
  assert.equal(w.document.querySelectorAll('.bottom-nav button').length, 4);
  assert.equal(w.document.querySelector('[data-view="tools"]'), null);
  const display = w.document.getElementById('chat-display-toggle');
  assert.ok(display); display.click(); await wait(15);
  assert.equal(display.textContent, '整理视图');
  assert.equal(display.getAttribute('aria-pressed'), 'true');
  display.click(); await wait(15); assert.equal(display.textContent, '原始记录');
  w.document.querySelector('#quick-prompts button').click();
  assert.match(w.document.getElementById('prompt').value, /查看当前项目/);
});
test('package controls launch real install, search and maintenance commands in the built-in shell',async t=>{
  const{w,requests,click}=await app(t);
  assert.match(w.document.getElementById('package-status').textContent,/APT 已就绪/);
  w.document.getElementById('package-names').value='clang make';
  await click('package-install');assert.equal(requests.filter(r=>r.route==='/terminal/start').at(-1).body.command,'pkg install -y clang make');
  await click('package-search');assert.equal(requests.filter(r=>r.route==='/terminal/start').at(-1).body.command,'pkg search clang make');
  for(const[id,command]of [['package-update','pkg update'],['package-upgrade','pkg upgrade'],['package-list','pkg list-installed'],['package-sources','termux-change-repo']]){
    await click(id);assert.equal(requests.filter(r=>r.route==='/terminal/start').at(-1).body.command,command);
  }
});
test('package form rejects command injection and empty package requests',async t=>{
  const{w,requests,click}=await app(t);
  for(const input of ['', 'clang; touch /tmp/no', '--allow-unauthenticated']){
    w.document.getElementById('package-names').value=input;await click('package-install');
  }
  assert.equal(requests.filter(r=>r.route==='/terminal/start').length,0);
});

test('presentation controls use native preferences and reflect overlay permission and notification state',async t=>{
 const{w}=await app(t);const settings={overlayEnabled:false,overlayPermission:false,completionSound:true,notificationsEnabled:false};let opened=false;
 w.Native.presentationSettings=()=>JSON.stringify(settings);
 w.Native.setOverlayEnabled=enabled=>{settings.overlayEnabled=enabled;w.nativeEvent('presentation',settings);};
 w.Native.setCompletionSound=enabled=>{settings.completionSound=enabled;w.nativeEvent('presentation',settings);};w.Native.notificationSettings=()=>{opened=true;};
 w.document.querySelector('[data-view="settings"]').click();
 const overlay=w.document.getElementById('overlay-enabled'),sound=w.document.getElementById('completion-sound');
 assert.equal(overlay.checked,false);assert.equal(sound.checked,true);assert.equal(overlay.disabled,false);assert.match(w.document.getElementById('notification-hint').textContent,/系统通知未开启/);
 overlay.click();assert.equal(settings.overlayEnabled,true);assert.match(w.document.getElementById('overlay-permission').textContent,/等待系统授权/);assert.equal(w.document.getElementById('overlay-permission-button').classList.contains('hidden'),false);
 settings.overlayPermission=true;await w.nativeEvent('presentation',settings);assert.match(w.document.getElementById('overlay-permission').textContent,/已开启/);
 sound.click();assert.equal(settings.completionSound,false);w.document.getElementById('notification-settings').click();await wait(15);assert.equal(opened,true);
});
test('Codex-mobile branding and ZHAOZ1491 signature appear with the community attribution',async t=>{
 const{w}=await app(t);assert.equal(w.document.title,'Codex-mobile');assert.equal(w.document.querySelector('.brand .wordmark').textContent,'Codex-mobile');assert.equal(w.document.querySelector('.about .wordmark').textContent,'Codex-mobile');assert.match(w.document.querySelector('.about').textContent,/ZHAOZ1491/);assert.match(w.document.querySelector('.about').textContent,/非 OpenAI 官方客户端/);
});

test('screen options are opt-in and denied lock authorization keeps the switches off',async t=>{
 const{w}=await app(t);const settings={keepScreenOn:false,autoLock:false,darkStandby:false,lockPermission:false};const calls=[];
 w.Native.presentationSettings=()=>JSON.stringify(settings);
 w.Native.setScreenOption=(key,enabled)=>{calls.push([key,enabled]);if(key==='keepScreenOn'||settings.lockPermission)settings[key]=enabled;w.nativeEvent('presentation',settings);};
 w.document.querySelector('[data-view="settings"]').click();
 for(const id of ['keep-screen-on','auto-lock','dark-standby']){assert.equal(w.document.getElementById(id).checked,false);assert.equal(w.document.getElementById(id).disabled,false);}
 w.document.getElementById('keep-screen-on').click();assert.equal(settings.keepScreenOn,true);
 w.document.getElementById('auto-lock').click();assert.deepEqual(calls.at(-1),['autoLock',true]);assert.equal(w.document.getElementById('auto-lock').checked,false);
 w.document.getElementById('dark-standby').click();assert.equal(w.document.getElementById('dark-standby').checked,false);assert.match(w.document.getElementById('lock-permission-status').textContent,/未授权/);
 settings.lockPermission=true;await w.nativeEvent('presentation',settings);w.document.getElementById('auto-lock').click();w.document.getElementById('dark-standby').click();
 assert.equal(settings.autoLock,true);assert.equal(settings.darkStandby,true);assert.match(w.document.getElementById('lock-permission-status').textContent,/PIN、图案或密码/);
});

test('lock authorization can be requested and revoked without changing the keep-on preference',async t=>{
 const{w,click}=await app(t);let requested=0;const settings={keepScreenOn:true,autoLock:true,darkStandby:true,lockPermission:true};
 w.Native.presentationSettings=()=>JSON.stringify(settings);w.Native.setScreenOption=()=>{};
 w.Native.requestLockPermission=()=>{requested++;};w.Native.revokeLockPermission=()=>{settings.autoLock=false;settings.darkStandby=false;settings.lockPermission=false;w.nativeEvent('presentation',settings);};
 w.document.querySelector('[data-view="settings"]').click();assert.equal(w.document.getElementById('lock-permission-revoke').classList.contains('hidden'),false);
 await click('lock-permission-revoke');assert.equal(w.document.getElementById('auto-lock').checked,false);assert.equal(w.document.getElementById('dark-standby').checked,false);assert.equal(w.document.getElementById('keep-screen-on').checked,true);
 await click('lock-permission-button');assert.equal(requested,1);
});

test('capsule preferences support fixed expansion and native notifications while the composer has no terminal shortcut',async t=>{
 const{w}=await app(t);const settings={overlayEnabled:true,overlayPermission:true,capsuleFixed:true,nativeCapsule:true,nativeCapsuleSupported:true};
 w.Native.presentationSettings=()=>JSON.stringify(settings);w.Native.setScreenOption=(key,enabled)=>{settings[key]=enabled;w.nativeEvent('presentation',settings);};
  w.document.querySelector('[data-view="settings"]').click();assert.equal(w.document.getElementById('capsule-fixed').checked,true);assert.match(w.document.getElementById('overlay-permission').textContent,/单击展开.*双击返回/);assert.match(w.document.getElementById('native-capsule-hint').textContent,/系统权限/);
 w.document.getElementById('capsule-fixed').click();assert.equal(settings.capsuleFixed,false);assert.match(w.document.getElementById('overlay-permission').textContent,/可拖动/);
 w.document.getElementById('native-capsule').click();assert.equal(settings.nativeCapsule,false);
 assert.equal(w.document.getElementById('terminal-shortcut'),null);assert.equal(w.document.querySelector('.compose-foot button'),null);assert.ok(w.document.querySelector('.bottom-nav [data-view="terminal"]'));
});

test('chat starts a real protocol turn and renders streaming messages safely', async t => {
  const { w, requests, click } = await app(t);
  await click('thread-name-button'); w.document.getElementById('thread-name-input').value = '修复代码'; w.document.querySelector('#modal-actions button').click(); await wait(15);
  w.document.getElementById('prompt').value = '请帮我修复代码'; await click('send-button');
  const start = requests.find(r => r.body.method === 'thread/start');
  assert.equal(start.body.params.cwd, '/home/test/project');
  assert.equal(start.body.params.sandbox, 'workspace-write');
  const turn = requests.find(r => r.body.method === 'turn/start');
  assert.equal(turn.body.params.input[0].text, '请帮我修复代码');
  assert.equal(turn.body.params.threadId, 'thread-1');
  w.__testHandleEvent({ method: 'item/agentMessage/delta', params: { threadId: 'thread-1', itemId: 'answer-1', delta: '<img src=x onerror=alert(1)>' } });
  assert.equal(w.document.querySelector('.message.assistant img'), null);
  assert.match(w.document.getElementById('message-answer-1').textContent, /<img src=x/);
  w.__testHandleEvent({ method: 'turn/completed', params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed' } } });
  assert.equal(w.document.getElementById('send-button').disabled, false);
});

test('slash-prefixed chat text is sent as a prompt instead of opening the terminal', async t => {
  const { w, requests, click } = await app(t);
  await click('thread-name-button'); w.document.getElementById('thread-name-input').value = '路径任务'; w.document.querySelector('#modal-actions button').click(); await wait(15);
  w.document.getElementById('prompt').value = '/storage/emulated/0/Documents/project';
  await click('send-button');
  const turn = requests.find(request => request.body.method === 'turn/start');
  assert.ok(turn);
  assert.equal(turn.body.params.input[0].text, '/storage/emulated/0/Documents/project');
  assert.equal(requests.some(request => request.route === '/terminal/start'), false);
  assert.ok(w.document.getElementById('view-chat').classList.contains('active'));
});

test('a running chat can be left running while a new independent conversation starts', async t => {
  let nextThread = 0;
  const { w, requests, click } = await app(t, (route, body) => {
    if (route !== '/rpc') return undefined;
    if (body.method === 'thread/start') return { thread: { id: 'parallel-thread-' + (++nextThread), turns: [] } };
    if (body.method === 'turn/start') return { turn: { id: 'parallel-turn-' + nextThread, status: 'inProgress' } };
    return undefined;
  });
  await click('thread-name-button'); w.document.getElementById('thread-name-input').value = '第一会话'; w.document.querySelector('#modal-actions button').click(); await wait(15);
  w.document.getElementById('prompt').value = '第一会话任务'; await click('send-button');
  assert.equal(requests.filter(request => request.body.method === 'turn/start').length, 1);
  assert.equal(w.document.getElementById('turn-status').classList.contains('hidden'), false);
  await click('new-thread-button');
  w.document.getElementById('new-thread-name').value = '第二会话'; w.document.querySelector('#modal-actions button').click(); await wait(15);
  assert.equal(w.document.getElementById('turn-status').classList.contains('hidden'), true);
  w.document.getElementById('prompt').value = '第二会话任务'; await click('send-button');
  const starts = requests.filter(request => request.body.method === 'thread/start');
  const turns = requests.filter(request => request.body.method === 'turn/start');
  assert.equal(starts.length, 2);
  assert.equal(turns.length, 2);
  assert.notEqual(turns[0].body.params.threadId, turns[1].body.params.threadId);
  assert.ok(turns.every(request => request.body.params.threadId.startsWith('parallel-thread-')));
  assert.equal(requests.some(request => request.body.method === 'turn/interrupt'), false);
});

test('new sessions require a short name before creation and retain it instead of using the first prompt', async t => {
  const { w, requests, click } = await app(t);
  w.__testSetPendingThreadName('');
  await click('new-thread-button');
  assert.equal(w.document.getElementById('modal-title').textContent, '命名新会话');
  assert.ok(w.document.getElementById('new-thread-name'));
  w.document.querySelector('#modal-actions button').click(); await wait(10);
  assert.equal(requests.some(request => request.body.method === 'thread/start'), false);
  assert.match(w.document.getElementById('toast').textContent, /请输入会话名称/);
  w.document.getElementById('new-thread-name').value = '发布前检查';
  w.document.querySelector('#modal-actions button').click(); await wait(10);
  assert.equal(w.document.getElementById('thread-name-button').textContent, '发布前检查');
  w.document.getElementById('prompt').value = '这是一条特别长的首句，不应该被当成会话名字显示';
  await click('send-button');
  assert.equal(w.document.getElementById('thread-name-button').textContent, '发布前检查');
  assert.equal(w.localStorage.getItem('threadNames') !== null, true);
});

test('approval and sandbox settings explain their separate roles and common combinations', async t => {
  const { w } = await app(t);
  const settings = w.document.querySelector('#view-settings');
  assert.match(settings.textContent, /审批策略：控制“执行前是否询问”/);
  assert.match(settings.textContent, /沙盒：控制“能访问和修改的范围”/);
  assert.match(settings.textContent, /按需审批 *项目内写入|按需审批.*项目内写入/s);
  assert.match(settings.textContent, /不请求审批：不弹出审批请求，但不会突破沙盒限制/);
});

test('saving an unused provider leaves the active chat and its provider selection intact', async t => {
  const { w, click, requests } = await app(t, (route, body) => {
    if (route === '/providers') return { revision: 1, activeId: 'provider-active', providers: [
      { id: 'provider-active', name: '当前接口', baseUrl: 'https://active.test/v1', model: 'active-model', hasKey: true, models: [] }
    ] };
    if (route === '/providers/save') return { revision: 2, activeId: 'provider-active', providers: [
      { id: 'provider-active', name: '当前接口', baseUrl: 'https://active.test/v1', model: 'active-model', hasKey: true, models: [] },
      { id: 'provider-new', name: body.name, baseUrl: body.baseUrl, model: body.model, hasKey: true, models: [] }
    ] };
    return undefined;
  });
  await click('history-button');
  w.document.querySelector('.history-item>button').click(); await wait(15);
  const originalId = w.document.querySelector('.conversation-turn')?.dataset.turnId;
  await click('provider-add');
  w.document.getElementById('provider-name').value = '稍后用的接口';
  w.document.getElementById('provider-url').value = 'https://new.test/v1';
  w.document.getElementById('provider-key').value = 'new-test-key';
  w.document.getElementById('provider-model').value = 'new-model';
  w.document.querySelector('#modal-actions button').click(); await wait(25);
  assert.ok(requests.some(request => request.route === '/providers/save' && request.body.activate === false));
  assert.equal(w.document.getElementById('provider-current').textContent, '当前：当前接口');
  assert.equal(w.document.querySelector('.conversation-turn')?.dataset.turnId, originalId);
  assert.equal(w.document.querySelector('#provider-list .provider-row.selected strong')?.textContent, '当前接口');
});

test('native task notification permission status is shown separately from the self-drawn fallback',async t=>{
  const{w,click}=await app(t);let opened=0;
  const settings={nativeCapsule:true,nativeCapsuleSupported:true,nativeCapsulePlatform:'xiaomi',nativeFocusProtocol:3,nativeCapsulePermission:'denied',overlayEnabled:true,overlayPermission:true,notificationsEnabled:true};
  w.Native.presentationSettings=()=>JSON.stringify(settings);w.Native.nativeNotificationSettings=()=>{opened++;};
  w.document.querySelector('[data-view="settings"]').click();
  const hint=w.document.getElementById('native-capsule-hint'),overlay=w.document.getElementById('overlay-permission');
  assert.match(hint.textContent,/原生任务通知协议/);assert.match(hint.textContent,/尚未允许/);assert.match(overlay.textContent,/自绘备用/);
  assert.match(w.document.querySelector('#overlay-enabled').closest('label').textContent,/自绘/);
  await click('native-capsule-settings');assert.equal(opened,1);
  settings.nativeCapsulePermission='granted';await w.nativeEvent('presentation',settings);
  assert.match(hint.textContent,/系统权限已允许/);assert.match(overlay.textContent,/备用自绘悬浮窗暂不显示/);
  settings.nativeCapsule=false;await w.nativeEvent('presentation',settings);assert.match(overlay.textContent,/自绘备用窗已开启/);
});

test('unknown native permission and disabled channels never claim a visible system capsule',async t=>{
  const{w}=await app(t);const settings={nativeCapsuleSupported:true,nativeCapsulePlatform:'xiaomi',nativeFocusProtocol:3,nativeCapsulePermission:'unknown',notificationsEnabled:true,overlayEnabled:true,overlayPermission:true};
  w.Native.presentationSettings=()=>JSON.stringify(settings);w.document.querySelector('[data-view="settings"]').click();
  const hint=w.document.getElementById('native-capsule-hint');assert.match(hint.textContent,/尚未确认/);assert.doesNotMatch(hint.textContent,/已显示原生胶囊[。；]/);
  settings.nativeCapsulePermission='granted';settings.nativeCapsuleChannelEnabled=false;await w.nativeEvent('presentation',settings);
  assert.match(hint.textContent,/通知渠道已关闭/);assert.match(w.document.getElementById('overlay-permission').textContent,/自绘备用窗已开启/);
  settings.notificationsEnabled=false;await w.nativeEvent('presentation',settings);assert.match(hint.textContent,/系统通知未开启/);
});

test('history resumes persisted content and model selection updates preferences', async t => {
  const { w, click, requests } = await app(t);
  await click('history-button');
  assert.match(w.document.getElementById('history-list').textContent, /真实历史会话/);
  w.document.querySelector('.history-item>button').click(); await wait(15);
  assert.match(w.document.getElementById('messages').textContent, /历史内容/);
  await click('model-button');
  const model = [...w.document.querySelectorAll('.modal-option')].find(e => e.textContent.includes('测试模型'));
  model.click(); assert.equal(w.document.getElementById('model-label').textContent, 'test-model');
  assert.ok(requests.some(r => r.body.method === 'thread/resume'));
});

test('switching sessions across workspaces ignores target events until history is ready', async t => {
  let emitted = false;
  const threads = {
    'thread-a': { id: 'thread-a', cwd: '/home/test/project', turns: [
      { id: 'turn-a', status: 'completed', items: [{ id: 'a-answer', type: 'agentMessage', phase: 'final_answer', text: 'A 会话内容' }] }
    ] },
    'thread-b': { id: 'thread-b', cwd: '/home/test/other', turns: [
      { id: 'turn-b', status: 'completed', items: [{ id: 'shared-item', type: 'commandExecution', command: 'B 命令', aggregatedOutput: 'B 会话内容', status: 'completed' }] }
    ] }
  };
  const { w, click } = await app(t, (route, body) => {
    if (route === '/rpc' && body.method === 'thread/list') {
      return { data: [
        { id: 'thread-a', preview: '会话 A', cwd: '/home/test/project' },
        { id: 'thread-b', preview: '会话 B', cwd: '/home/test/other' }
      ], nextCursor: null };
    }
    if (route === '/rpc' && body.method === 'thread/resume') return { thread: threads[body.params.threadId] };
    if (route === '/workspace' && !emitted) {
      emitted = true;
      w.__testHandleEvent({ method: 'item/agentMessage/delta', params: { threadId: 'thread-b', turnId: 'turn-b',
        itemId: 'shared-item', delta: 'late answer' } });
    }
    return undefined;
  });
  await click('history-button');
  w.document.querySelectorAll('.history-item > button:not(.history-menu)')[0].click(); await wait(20);
  await click('history-button');
  w.document.querySelectorAll('.history-item > button:not(.history-menu)')[1].click(); await wait(30);
  assert.doesNotMatch(w.document.getElementById('toast').textContent, /Cannot set properties of null/);
  assert.match(w.document.getElementById('messages').textContent, /B 会话内容/);
});

test('internal read-only directory instructions stay hidden from resumed chat and exported records', async t => {
  const internal = '本次任务可使用以下用户添加的本地目录。读取其中的文件需要使用文件工具。\n{"path":"/storage/emulated/0/Download","access":"read-only"}';
  const transcript = { id: 'thread-1', cwd: '/home/test/project', turns: [{ id: 'turn-1', status: 'completed', items: [
    { id: 'user-q', type: 'userMessage', content: [{ type: 'text', text: '请分析下载目录里的文件' }, { type: 'text', text: internal }] },
    { id: 'answer', type: 'agentMessage', phase: 'final_answer', text: '我会用只读方式分析该目录。' }
  ] }] };
  const { w, exports, click } = await app(t, (route, body) => route === '/rpc' && body.method === 'thread/resume' ? { thread: transcript } : undefined);
  await click('history-button'); w.document.querySelector('.history-item>button').click(); await wait(15);
  assert.match(w.document.getElementById('messages').textContent, /请分析下载目录里的文件/);
  assert.doesNotMatch(w.document.getElementById('messages').textContent, /本次任务可使用以下用户添加的本地目录/);
  await click('export-thread-button');
  [...w.document.querySelectorAll('#modal-actions button')].find(button => button.textContent === '完整记录').click(); await wait(20);
  assert.equal(exports.length, 1);
  assert.doesNotMatch(exports[0].content, /本次任务可使用以下用户添加的本地目录/);
});

test('chat navigation uses a vertical conversation scrubber and exports the selected full history', async t => {
  const transcript = { id: 'thread-1', cwd: '/home/test/project', turns: [{ id: 'turn-1', status: 'completed', items: [
    { id: 'user-q', type: 'userMessage', content: [{ type: 'text', text: '用户问题' }] },
    { id: 'interim', type: 'agentMessage', phase: 'commentary', text: '中间说明' },
    { id: 'tool', type: 'commandExecution', command: 'npm test', aggregatedOutput: '测试输出' },
    { id: 'answer', type: 'agentMessage', phase: 'final_answer', text: '最终回答' }
  ] }] };
  const { w, exports, click } = await app(t, (route, body) => route === '/rpc' && body.method === 'thread/resume' ? { thread: transcript } : undefined);
  assert.ok(w.document.querySelector('#chat-scrollbar #messages-progress'));
  assert.ok(w.document.querySelector('#chat-scrollbar #messages-top'));
  assert.ok(w.document.querySelector('#chat-scrollbar #messages-bottom'));
  const css = fs.readFileSync(path.join(assets, 'chat.css'), 'utf8');
  assert.match(css, /\.chat-scrollbar input\[type=range\][^{]*\{[^}]*writing-mode:vertical-lr/);
  assert.match(css, /\.chat-scrollbar input\[type=range\][^{]*\{[^}]*direction:ltr/);
  assert.match(css, /\.chat-scrollbar\{[^}]*opacity:0;[^}]*visibility:hidden/);
  assert.match(css, /\.chat-scrollbar\.visible\{opacity:\.58;visibility:visible/);
  assert.doesNotMatch(css, /\.chat-raw\s+#chat-scrollbar\s*\{[^}]*display\s*:\s*none/);
  assert.match(script, /function revealChatScrollbar\(\)[\s\S]*setTimeout\(\(\) => bar\.classList\.remove\('visible'\), 1100\)/);
  const messages = w.document.getElementById('messages'), range = w.document.getElementById('messages-progress');
  Object.defineProperties(messages, { scrollHeight: { configurable: true, value: 1200 }, clientHeight: { configurable: true, value: 200 } });
  messages.scrollTop = 600; messages.dispatchEvent(new w.Event('scroll'));
  assert.equal(range.value, '600');
  range.value = '800'; range.dispatchEvent(new w.Event('input'));
  assert.equal(messages.scrollTop, 800);
  await click('history-button'); w.document.querySelector('.history-item>button').click(); await wait(15);
  await click('export-thread-button');
  assert.match(w.document.getElementById('modal-body').textContent, /纯问答/);
  [...w.document.querySelectorAll('#modal-actions button')].find(button => button.textContent === '完整记录').click(); await wait(25);
  assert.equal(exports.length, 1);
  assert.equal(exports[0].name, 'codex-session-thread-1.md');
  assert.match(exports[0].content, /npm test/);
  assert.match(exports[0].content, /中间说明/);
});

test('pure Q&A export contains only user questions and a deduplicated assistant answer', async t => {
  const transcript = { id: 'thread-1', cwd: '/home/test/project', turns: [{ id: 'turn-1', status: 'completed', items: [
    { id: 'user-q', type: 'userMessage', content: [{ type: 'text', text: '用户问题' }] },
    { id: 'interim', type: 'agentMessage', phase: 'commentary', text: '中间说明' },
    { id: 'answer-part-1', type: 'agentMessage', phase: 'final_answer', text: '这是回复的第一部分' },
    { id: 'answer-part-2', type: 'agentMessage', phase: 'final_answer', text: '这是回复的第一部分\n这是回复的第二部分' },
    { id: 'answer-duplicate', type: 'agentMessage', phase: 'final_answer', text: '这是回复的第一部分\n这是回复的第二部分' },
    { id: 'tool', type: 'commandExecution', command: 'npm test', aggregatedOutput: '测试输出' },
    { id: 'empty-answer', type: 'agentMessage', phase: 'final_answer', text: '  ' }
  ] }] };
  const { w, exports, click } = await app(t, (route, body) => route === '/rpc' && body.method === 'thread/resume' ? { thread: transcript } : undefined);
  await click('history-button'); w.document.querySelector('.history-item>button').click(); await wait(15);
  await click('export-thread-button');
  [...w.document.querySelectorAll('#modal-actions button')].find(button => button.textContent === '纯问答').click(); await wait(25);
  assert.equal(exports.length, 1);
  assert.equal(exports[0].name, 'codex-session-thread-1-qa.md');
  assert.match(exports[0].content, /用户问题/);
  assert.match(exports[0].content, /这是回复的第一部分\n这是回复的第二部分/);
  assert.equal((exports[0].content.match(/## Codex/g) || []).length, 1);
  assert.equal((exports[0].content.match(/这是回复的第一部分/g) || []).length, 1);
  assert.doesNotMatch(exports[0].content, /空回答|## Codex\n\n\s*$/);
  assert.doesNotMatch(exports[0].content, /npm test|测试输出|中间说明|## 任务/);
});

test('full session export has one Codex block per turn and folds repeated response snapshots', async t => {
  const transcript = { id: 'thread-1', cwd: '/home/test/project', turns: [{ id: 'turn-1', status: 'completed', items: [
    { id: 'user-q', type: 'userMessage', content: [{ type: 'text', text: '用户问题' }] },
    { id: 'answer-part-1', type: 'agentMessage', phase: 'final_answer', text: '回复第一段' },
    { id: 'tool', type: 'commandExecution', command: 'npm test', aggregatedOutput: '测试输出' },
    { id: 'answer-part-2', type: 'agentMessage', phase: 'final_answer', text: '回复第一段\n回复第二段' },
    { id: 'answer-duplicate', type: 'agentMessage', phase: 'final_answer', text: '回复第一段\n回复第二段' }
  ] }] };
  const { w, exports, click } = await app(t, (route, body) => route === '/rpc' && body.method === 'thread/resume' ? { thread: transcript } : undefined);
  await click('history-button'); w.document.querySelector('.history-item>button').click(); await wait(15);
  await click('export-thread-button');
  [...w.document.querySelectorAll('#modal-actions button')].find(button => button.textContent === '完整记录').click(); await wait(25);
  assert.equal(exports.length, 1);
  assert.equal(exports[0].name, 'codex-session-thread-1.md');
  assert.equal((exports[0].content.match(/### Codex/g) || []).length, 1);
  assert.equal((exports[0].content.match(/回复第一段/g) || []).length, 1);
  assert.match(exports[0].content, /执行：npm test/);
  assert.match(exports[0].content, /测试输出/);
});

test('single chat display switch toggles organized details and chronological raw output without losing events', async t => {
  const { w, click } = await app(t);
  assert.equal(w.document.getElementById('chat-display-toggle').textContent, '原始记录');
  w.__testHandleEvent({ method: 'turn/started', params: { turn: { id: 'raw-turn' } } });
  w.__testHandleEvent({ method: 'item/completed', params: { turnId: 'raw-turn', item: { id: 'raw-user', type: 'userMessage', content: [{ type: 'text', text: '为什么刚才的问题不见了？' }] } } });
  w.__testHandleEvent({ method: 'item/completed', params: { turnId: 'raw-turn', item: { id: 'raw-note', type: 'agentMessage', phase: 'commentary', text: '中途进度说明' } } });
  w.__testHandleEvent({ method: 'item/completed', params: { turnId: 'raw-turn', item: { id: 'raw-command', type: 'commandExecution', command: 'npm test', aggregatedOutput: '测试输出', status: 'completed' } } });
  w.__testHandleEvent({ method: 'item/completed', params: { turnId: 'raw-turn', item: { id: 'raw-answer', type: 'agentMessage', phase: 'final_answer', text: '**最终回复**' } } });
  const turn = w.document.querySelector('.conversation-turn');
  assert.equal(turn.querySelector('.execution-group').hidden, false);
  assert.equal(turn.querySelector('.execution-group').open, true);
  await click('chat-display-toggle');
  assert.equal(w.document.body.classList.contains('chat-raw'), true);
  assert.equal(w.document.getElementById('chat-scrollbar').classList.contains('visible'), false);
  const scrollbar = w.document.getElementById('chat-scrollbar');
  scrollbar.classList.add('visible');
  assert.equal(scrollbar.classList.contains('visible'), true);
  const messageScroller = w.document.getElementById('messages'), range = w.document.getElementById('messages-progress');
  Object.defineProperties(messageScroller, { scrollHeight: { configurable: true, value: 1200 }, clientHeight: { configurable: true, value: 200 } });
  range.value = '750'; range.dispatchEvent(new w.Event('input'));
  assert.equal(messageScroller.scrollTop, 750);
  assert.equal(turn.querySelector('.execution-group').hidden, true);
  assert.equal(turn.querySelector('.raw-turn-output').hidden, false);
  assert.equal(turn.querySelectorAll('.raw-turn-output .execution-group, .raw-turn-output .todo-item').length, 0);
  assert.deepEqual([...turn.querySelector('.raw-turn-entries').children].map(node => node.id), ['message-raw-user', 'message-raw-note', 'message-raw-command', 'message-raw-answer']);
  assert.equal(turn.querySelector('#message-raw-note .message-content').textContent, '中途进度说明');
  assert.equal(turn.querySelector('#message-raw-command .tool-content').textContent, '测试输出');
  assert.equal(turn.querySelector('#message-raw-answer .message-content').textContent, '**最终回复**');
  assert.match(turn.querySelector('.raw-turn-output').textContent, /为什么刚才的问题不见了？/);
  await click('chat-display-toggle');
  assert.equal(w.document.body.classList.contains('chat-raw'), false);
  assert.equal(turn.querySelector('.raw-turn-output').hidden, true);
  assert.equal(turn.querySelector('.execution-group').hidden, false);
  assert.equal(turn.querySelector('#message-raw-answer').closest('.turn-answer') !== null, true);
  assert.match(turn.querySelector('.turn-user').textContent, /为什么刚才的问题不见了？/);
});

test('permission approvals return permission profiles instead of command decisions', async t => {
  const { w, requests } = await app(t);
  w.__testHandleEvent({ id: 'approval-1', method: 'item/permissions/requestApproval', params: { threadId: 'thread-1', permissions: { network: { enabled: true } } } });
  const allow = [...w.document.querySelectorAll('#modal-actions button')].find(e => e.textContent === '允许本次');
  assert.ok(allow); allow.click(); await wait(15);
  const response = requests.find(r => r.route === '/rpc/respond');
  assert.deepEqual(response.body.result, { permissions: { network: { enabled: true } }, scope: 'turn' });
  assert.ok(w.document.getElementById('modal').classList.contains('hidden'));
});

test('file editor sends conflict hashes and keeps edits after save failure', async t => {
  let fail = true;
  const { w, requests } = await app(t, route => route === '/file' && fail ? { error: '文件已被其他操作修改' } : undefined);
  w.document.querySelector('[data-view="files"]').click(); await wait(15);
  w.document.querySelector('.file-row').click(); await wait(15);
  const editor = w.document.querySelector('.editor'); editor.value = '修改'; editor.dispatchEvent(new w.Event('input'));
  const save = [...w.document.querySelectorAll('#modal-actions button')].find(e => e.textContent === '保存文件');
  save.click(); await wait(15);
  assert.equal(editor.value, '修改'); assert.match(w.document.getElementById('toast').textContent, /其他操作修改/);
  fail = false; save.click(); await wait(15);
  const request = requests.find(r => r.route === '/file'); assert.equal(request.body.hash, 'hash-1');
  assert.match(w.document.getElementById('toast').textContent, /已保存/);
});

test('history session actions do not implicitly jump to the terminal', async t => {
  const { w, requests, click } = await app(t);
  await click('history-button');
  w.document.querySelector('.history-menu').click();
  assert.doesNotMatch(w.document.getElementById('modal-body').textContent, /在终端继续/);
  assert.ok(requests.every(request => request.route !== '/terminal/start'));
  assert.ok(w.document.getElementById('view-chat').classList.contains('active'));
});

test('API key login goes to the core and is not persisted in WebView storage', async t => {
  const { w, requests, click } = await app(t);
  await click('apikey-button');
  const input = w.document.getElementById('api-key-input');
  assert.equal(input.type, 'password'); input.value = 'test-key-only';
  w.document.querySelector('#modal-actions button').click(); await wait(15);
  const request = requests.find(r => r.body.method === 'account/login/start');
  assert.deepEqual(request.body.params, { type: 'apiKey', apiKey: 'test-key-only' });
  assert.equal(input.value, '');
  assert.ok(!JSON.stringify(w.localStorage).includes('test-key-only'));
});

async function fillProvider(w, click, name = '我的接口', model = 'my-model', activate = true) {
  await click('provider-add');
  for (const [id, value] of Object.entries({ 'provider-name': name, 'provider-url': 'https://example.test/v1',
    'provider-key': 'ui-test-key-only', 'provider-model': model })) {
    const input = w.document.getElementById(id); input.value = value; input.dispatchEvent(new w.Event('input', { bubbles: true }));
  }
  const keyInput = w.document.getElementById('provider-key');
  const label = activate ? '保存并使用' : '仅保存';
  [...w.document.querySelectorAll('#modal-actions button')].find(b => b.textContent === label).click(); await wait(15);
  return keyInput;
}

test('third-party provider form saves separate address, key and model without editing config', async t => {
  const { w, requests, click } = await app(t);
  const keyInput = await fillProvider(w, click);
  const request = requests.find(r => r.route === '/providers/save');
  assert.equal(request.body.baseUrl, 'https://example.test/v1');
  assert.equal(request.body.apiKey, 'ui-test-key-only'); assert.equal(request.body.model, 'my-model');
  assert.equal(request.body.activate, true);
  assert.ok(!requests.some(r => r.route === '/config' || r.body.method === 'account/login/start'));
  assert.equal(w.document.getElementById('model-label').textContent, 'my-model');
  assert.match(w.document.getElementById('provider-list').textContent, /我的接口/);
  assert.match(w.document.getElementById('provider-list').textContent, /Key 已保存/);
  assert.equal(keyInput.value, ''); assert.ok(!JSON.stringify(w.localStorage).includes('ui-test-key-only'));
});

test('editing a provider leaves the existing key masked and sends no replacement when blank', async t => {
  const { w, requests, click } = await app(t);
  await fillProvider(w, click);
  [...w.document.querySelectorAll('.provider-row button')].find(b => b.textContent === '编辑').click(); await wait(15);
  const key = w.document.getElementById('provider-key');
  assert.equal(key.value, ''); assert.match(key.placeholder, /已保存/);
  w.document.getElementById('provider-model').value = 'updated-model';
  [...w.document.querySelectorAll('#modal-actions button')].find(b => b.textContent === '保存并使用').click(); await wait(15);
  const saved = requests.filter(r => r.route === '/providers/save').at(-1);
  assert.equal(saved.body.model, 'updated-model'); assert.equal(Object.hasOwn(saved.body, 'apiKey'), false);
});

test('model discovery fills a selectable model list and save can use the selected ID', async t => {
  const { w, requests, click } = await app(t);
  await click('provider-add');
  w.document.getElementById('provider-name').value = '第三方';
  w.document.getElementById('provider-url').value = 'https://example.test/v1';
  w.document.getElementById('provider-key').value = 'ui-test-key-only';
  await click('provider-read-models');
  const select = w.document.getElementById('provider-model-select');
  assert.equal(select.classList.contains('hidden'), false);
  select.value = 'thirdparty-b'; select.dispatchEvent(new w.Event('change'));
  [...w.document.querySelectorAll('#modal-actions button')].find(b => b.textContent === '保存并使用').click(); await wait(15);
  const request = requests.find(r => r.route === '/providers/save');
  assert.equal(request.body.model, 'thirdparty-b'); assert.deepEqual(request.body.models, ['thirdparty-a', 'thirdparty-b']);
});

test('providers switch and delete through the UI, and stale change events do not clear new work', async t => {
  const { w, requests, click } = await app(t);
  await fillProvider(w, click, '接口 A', 'model-a');
  await fillProvider(w, click, '接口 B', 'model-b', false);
  const rowB = [...w.document.querySelectorAll('.provider-row')].find(row => row.textContent.includes('接口 B'));
  [...rowB.querySelectorAll('button')].find(b => b.textContent === '使用').click(); await wait(15);
  assert.equal(w.document.getElementById('model-label').textContent, 'model-b');
  w.document.getElementById('prompt').value = '开始新任务'; await click('send-button');
  w.__testHandleEvent({ method: 'bridge/providerChanged', params: { revision: 3, activeProvider: { id: 'provider-2', model: 'model-b', name: '接口 B' } } });
  await wait(15); assert.equal(w.document.getElementById('send-button').disabled, true);
  w.__testHandleEvent({ method: 'turn/completed', params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed' } } });
  const activeB = [...w.document.querySelectorAll('.provider-row')].find(row => row.textContent.includes('接口 B'));
  [...activeB.querySelectorAll('button')].find(b => b.textContent === '删除').click(); await wait(15);
  assert.ok(requests.some(r => r.route === '/providers/delete'));
  assert.match(w.document.getElementById('provider-current').textContent, /跟随 Codex 配置/);
});

test('failed model discovery still allows manually entering a model and saving the provider', async t => {
  const { w, requests, click } = await app(t, route => route === '/providers/models' ? { error: '接口不支持模型列表，请手动填写' } : undefined);
  await click('provider-add');
  w.document.getElementById('provider-name').value = '手动接口';
  w.document.getElementById('provider-url').value = 'https://example.test/v1';
  await click('provider-read-models');
  assert.match(w.document.getElementById('toast').textContent, /手动填写/);
  w.document.getElementById('provider-model').value = 'manual-model';
  [...w.document.querySelectorAll('#modal-actions button')].find(b => b.textContent === '保存并使用').click(); await wait(15);
  assert.equal(requests.find(r => r.route === '/providers/save').body.model, 'manual-model');
});

test('file picker accepts arbitrary files and attachment metadata reaches the Codex turn', async t => {
  const { w, requests, click } = await app(t);
  let picked = false; w.Native.pickFiles = attach => { picked = attach; };
  await click('attach-button');
  w.document.querySelector('.upload-choice>button').click(); assert.equal(picked, true);
  await w.nativeEvent('fileUploaded', { attach: true, attachment: { name: 'report.docx', path: '/home/test/project/.codex-uploads/1/report.docx',
    kind: 'file', size: 4000, previewPath: '/home/test/project/.codex-uploads/1/extracted-text.txt' } });
  assert.match(w.document.getElementById('attachments').textContent, /report.docx/);
  w.document.getElementById('prompt').value = '总结这个文档'; await click('send-button');
  const turn = requests.find(r => r.body.method === 'turn/start');
  assert.ok(!turn.body.params.input.some(input => input.type === 'localImage'));
  assert.ok(turn.body.params.input.some(input => input.type === 'text' && input.text.includes('extracted-text.txt')));
});

test('upload progress blocks sending partial attachments and completion restores sending', async t => {
  const { w, requests, click } = await app(t);
  await w.nativeEvent('transferProgress', { stage: 'upload', name: 'large.zip', bytes: 100, total: 500, index: 1, count: 2 });
  w.document.getElementById('prompt').value = '读取文件'; await click('send-button');
  assert.ok(!requests.some(r => r.body.method === 'turn/start'));
  assert.equal(w.document.getElementById('transfer-status').classList.contains('hidden'), false);
  await w.nativeEvent('transferComplete', { success: 2, count: 2, attach: true }); await click('send-button');
  assert.ok(requests.some(r => r.body.method === 'turn/start'));
});

test('binary file metadata provides download and save-as without attempting text editing', async t => {
  const { w, requests } = await app(t, route => route.startsWith('/file/info?') ? { path: '/home/test/project/result.pdf', name: 'result.pdf', mime: 'application/pdf', size: 123, text: false, writable: true } : undefined);
  const downloads = []; w.Native.downloadFile = (file, saveAs) => downloads.push({ file, saveAs });
  w.document.querySelector('[data-view="files"]').click(); await wait(15);
  w.document.querySelector('.file-row').click(); await wait(15);
  assert.equal(w.document.querySelector('.editor'), null);
  [...w.document.querySelectorAll('#modal-actions button')].find(b => b.textContent === '下载文件').click(); await wait(15);
  [...w.document.querySelectorAll('#modal-actions button')].find(b => b.textContent === '另存为').click(); await wait(15);
  assert.deepEqual(downloads, [{ file: '/home/test/project/result.pdf', saveAs: false }, { file: '/home/test/project/result.pdf', saveAs: true }]);
  assert.ok(!requests.some(r => r.route.startsWith('/file?')));
});

test('generated file links and recent artifact cards expose actual download controls', async t => {
  const artifact = { path: '/home/test/project/result.zip', name: 'result.zip', size: 400, mime: 'application/zip', text: false, writable: true };
  const { w } = await app(t, route => route === '/artifacts' ? { files: [artifact] } : route.startsWith('/file/info?') ? artifact : undefined);
  let download; w.Native.downloadFile = filename => { download = filename; };
  w.document.querySelector('[data-view="files"]').click(); await wait(15);
  w.document.querySelector('.artifact-card button').click(); assert.equal(download, artifact.path);
  w.__testHandleEvent({ method: 'item/started', params: { turnId: 'artifact-turn', item: { id: 'file-link', type: 'agentMessage', phase: 'final_answer', text: '' } } });
  w.__testHandleEvent({ method: 'item/agentMessage/delta', params: { turnId: 'artifact-turn', itemId: 'file-link', delta: '[下载压缩包](./result.zip)' } });
  const link = w.document.querySelector('.artifact-link'); assert.ok(link); link.click(); await wait(15);
  assert.equal(w.document.getElementById('modal-title').textContent, 'result.zip');
});

test('directory browser grants the chosen canonical path with the selected write permission', async t => {
  let roots = [];
  const { w, requests, click } = await app(t, (route, body) => {
    if (route.startsWith('/directories?')) return { path: '/storage/emulated/0/Documents', parent: '/storage/emulated/0', directories: [] };
    if (route === '/access/add') { roots = [{ id: 'root-1', path: body.path, writable: body.writable }]; return { roots }; }
    if (route === '/access') return { roots, home: '/home/test', workspace: '/home/test/project', pdfText: false };
    if (route.startsWith('/files?path=' + encodeURIComponent('/storage'))) return { path: '/storage/emulated/0/Documents', parent: null, entries: [] };
  });
  await click('access-add'); w.document.getElementById('directory-write').checked = true;
  [...w.document.querySelectorAll('#modal-actions button')].find(b => b.textContent === '授权此目录').click(); await wait(15);
  const grant = requests.find(r => r.route === '/access/add');
  assert.equal(grant.body.path, '/storage/emulated/0/Documents'); assert.equal(grant.body.writable, true);
  assert.match(w.document.getElementById('access-roots').textContent, /Documents/);
});

test('project directory chooser enables file writing by default and requires Android storage access', async t => {
  const { w, requests } = await app(t, route => route.startsWith('/directories?') ? { path: '/storage/emulated/0/Project', parent: '/storage/emulated/0', directories: [] } : undefined);
  w.Native.deviceInfo = () => JSON.stringify({ storage: false });
  await w.__testOpenDirectoryBrowser('workspace'); await wait(10);
  assert.equal(w.document.getElementById('directory-write').checked, true);
  w.document.querySelector('#modal-actions button').click(); await wait(15);
  assert.match(w.document.getElementById('toast').textContent, /尚未授予 App 文件访问权限/);
  assert.equal(requests.some(request => request.route === '/workspace'), false);
});

test('execution streams openly until the turn finishes and then collapses once', async t => {
  const { w, click } = await app(t);
  w.document.getElementById('prompt').value = '分析项目'; await click('send-button');
  w.__testHandleEvent({ method: 'turn/started', params: { turn: { id: 'turn-1' } } });
  for (let i = 0; i < 30; i++) w.__testHandleEvent({ method: 'item/completed', params: { turnId: 'turn-1', item: {
    id: 'cmd-' + i, type: 'commandExecution', command: 'read file-' + i, aggregatedOutput: 'long output\n'.repeat(100), status: 'completed'
  } } });
  const group = w.document.querySelector('.execution-group'); assert.equal(group.open, true);
  w.__testHandleEvent({ method: 'item/started', params: { turnId: 'turn-1', item: { id: 'answer', type: 'agentMessage', phase: 'final_answer', text: '' } } });
  assert.equal(group.open, true); assert.equal(w.document.getElementById('send-button').disabled, true);
  w.__testHandleEvent({ method: 'item/agentMessage/delta', params: { turnId: 'turn-1', itemId: 'answer', delta: '最终回复' } });
  w.__testHandleEvent({ method: 'turn/completed', params: { turn: { id: 'turn-1', status: 'completed' } } });
  assert.equal(w.document.querySelectorAll('.execution-group').length, 1); assert.equal(group.open, false);
  assert.equal(group.querySelectorAll('.tool-message').length, 30);
  assert.equal(group.querySelector('.execution-title').textContent, '执行过程');
  assert.equal(group.querySelector('.execution-count').textContent, '30 条');
  assert.match(group.querySelector('.execution-state').textContent, /已完成/);
  assert.equal(group.querySelector('details'), null);
  assert.equal(w.document.getElementById('message-answer').closest('.execution-group'), null);
  assert.equal(w.document.querySelector('.turn-answer>.message.assistant').textContent.includes('long output'), false);
});

test('commentary reasoning and tools share one open chronological log until final output', async t => {
  const { w } = await app(t);
  w.__testHandleEvent({ method: 'turn/started', params: { turn: { id: 'turn-live' } } });
  w.__testHandleEvent({ method: 'item/started', params: { turnId: 'turn-live', item: { id: 'progress', type: 'agentMessage', phase: 'commentary', text: '' } } });
  w.__testHandleEvent({ method: 'item/agentMessage/delta', params: { turnId: 'turn-live', itemId: 'progress', delta: '正在查看项目文件…' } });
  w.__testHandleEvent({ method: 'item/reasoning/summaryTextDelta', params: { turnId: 'turn-live', itemId: 'reasoning', summaryIndex: 0, delta: '比较几种处理方式' } });
  const group = w.document.querySelector('.execution-group'); assert.equal(group.open, true);
  for (const id of ['progress', 'reasoning']) assert.equal(w.document.getElementById('message-' + id).closest('details'), group);
  assert.match(group.textContent, /比较几种处理方式/);
  assert.equal(w.document.getElementById('turn-status-text').textContent.includes('比较'), false);
  w.__testHandleEvent({ method: 'item/commandExecution/outputDelta', params: { turnId: 'turn-live', itemId: 'command-live', delta: 'output one' } });
  w.__testHandleEvent({ method: 'item/commandExecution/outputDelta', params: { turnId: 'turn-live', itemId: 'command-live', delta: ' output two' } });
  assert.equal(group.open, true);
  assert.equal(group.querySelector('details'), null);
  assert.equal(group.querySelectorAll('.tool-message').length, 2);
  assert.match(w.document.getElementById('message-command-live').textContent, /output one output two/);
  assert.deepEqual([...group.querySelector('.execution-items').children].map(node => node.id), ['message-progress', 'message-reasoning', 'message-command-live']);
  w.__testHandleEvent({ method: 'item/completed', params: { turnId: 'turn-live', item: { id: 'final', type: 'agentMessage', phase: 'final_answer', text: '已完成' } } });
  assert.equal(group.open, true);
  w.__testHandleEvent({ method: 'turn/completed', params: { turn: { id: 'turn-live', status: 'completed' } } });
  assert.equal(group.open, false);
  assert.equal(w.document.getElementById('message-final').closest('details'), null);
  assert.equal(group.open, false);
});

test('completed history restores collapsed logs and separates legacy final replies', async t => {
  const { w, click } = await app(t, (route, body) => route === '/rpc' && body.method === 'thread/resume' ? {
    thread: { id: 'thread-1', cwd: '/home/test/project', turns: [1, 2].map(n => ({ id: 'old-turn-' + n, status: 'completed', items: [
      { id: 'user-' + n, type: 'userMessage', content: [{ type: 'text', text: '任务 ' + n }] },
      { id: 'interim-' + n, type: 'agentMessage', text: '准备执行 ' + n },
      { id: 'tool-' + n, type: 'fileChange', status: 'completed', changes: [{ path: 'file.txt', diff: '+text' }] },
      { id: 'result-' + n, type: 'agentMessage', text: '结果 ' + n }
    ] })) }
  } : undefined);
  await click('history-button'); w.document.querySelector('.history-item>button').click(); await wait(15);
  assert.equal(w.document.querySelectorAll('.conversation-turn').length, 2);
  assert.equal(w.document.querySelectorAll('.execution-group').length, 2);
  for (const n of [1, 2]) {
    const turn = w.document.querySelector('[data-turn-id="old-turn-' + n + '"]');
    assert.equal(turn.querySelector('.execution-group').open, false);
    assert.deepEqual([...turn.querySelector('.execution-items').children].map(node => node.id), ['message-interim-' + n, 'message-tool-' + n]);
    assert.deepEqual([...turn.querySelector('.turn-answer').children].map(node => node.id), ['message-result-' + n]);
    assert.ok(turn.querySelector('.turn-user #message-user-' + n));
  }
});

test('failed tools remain inspectable inside the collapsed group with a compact failure label', async t => {
  const { w } = await app(t);
  w.__testHandleEvent({ method: 'turn/started', params: { turn: { id: 'failed-turn' } } });
  w.__testHandleEvent({ method: 'item/completed', params: { turnId: 'failed-turn', item: { id: 'failed-tool', type: 'commandExecution', command: 'test', status: 'completed', exitCode: 1, aggregatedOutput: 'Test assertion failed' } } });
  w.__testHandleEvent({ method: 'turn/completed', params: { turn: { id: 'failed-turn', status: 'completed' } } });
  const group = w.document.querySelector('.execution-group'); assert.equal(group.open, false); assert.match(group.querySelector('.execution-state').textContent, /失败记录/);
  group.querySelector('summary').click(); assert.equal(group.open, true);
  assert.match(w.document.querySelector('.tool-message pre').textContent, /Test assertion failed/);
  assert.match(w.document.querySelector('.tool-summary').textContent, /^✕/);
});

test('every original thinking entry keeps its place when earlier tools and thoughts update late', async t => {
  const { w } = await app(t);
  const emit = (method, item) => w.__testHandleEvent({ method, params: { turnId: 'ordered', item } });
  w.__testHandleEvent({ method: 'turn/started', params: { turn: { id: 'ordered' } } });
  const think = (id, text) => emit('item/completed', { id, type: 'reasoning', summary: [text] });
  think('think-a', '先检查输入'); think('think-b', '再选择方案');
  const rows = () => [...w.document.querySelector('.execution-items').children];
  assert.equal(rows().length, 2); const first = rows()[0];
  emit('item/started', { id: 'ordered-cmd', type: 'commandExecution', command: '检查文件' });
  const group = w.document.querySelector('.execution-group'); assert.equal(group.open, true);
  think('think-c', '根据输出调整'); think('think-d', '准备验证');
  emit('item/completed', { id: 'ordered-search', type: 'webSearch', status: 'completed' });
  think('think-e', '核对资料');
  w.__testHandleEvent({ method: 'item/reasoning/summaryTextDelta', params: { turnId: 'ordered', itemId: 'think-b', summaryIndex: 0, delta: '，保留细节' } });
  emit('item/completed', { id: 'ordered-cmd', type: 'commandExecution', command: '检查文件', status: 'completed', aggregatedOutput: 'ok' });
  assert.deepEqual(rows().map(node => node.id), ['message-think-a', 'message-think-b', 'message-ordered-cmd', 'message-think-c', 'message-think-d', 'message-ordered-search', 'message-think-e']);
  assert.equal(rows()[0], first); assert.equal(group.open, true);
  assert.match(first.textContent, /先检查输入/); assert.match(rows()[1].textContent, /再选择方案，保留细节/);
  assert.match(rows()[3].textContent, /根据输出调整/); assert.match(rows()[4].textContent, /准备验证/);
  assert.equal(group.querySelector('details'), null);
  assert.equal(w.document.querySelectorAll('#message-think-b').length, 1);
});

test('all interim text and thinking stay in the log while final text uses the main conversation', async t => {
  const { w } = await app(t);
  const emit = item => w.__testHandleEvent({ method: 'item/completed', params: { turnId: 'mixed', item } });
  emit({ id: 'mixed-r1', type: 'reasoning', summary: ['分析输入'] });
  emit({ id: 'mixed-note', type: 'agentMessage', phase: 'commentary', text: '接下来执行检查' });
  emit({ id: 'mixed-r2', type: 'reasoning', content: ['补充判断'] });
  emit({ id: 'mixed-command', type: 'commandExecution', command: 'run check', status: 'completed' });
  emit({ id: 'mixed-note2', type: 'agentMessage', phase: 'commentary', text: '检查完成，准备结果' });
  emit({ id: 'mixed-final', type: 'agentMessage', phase: 'final_answer', text: '最终结果' });
  w.__testHandleEvent({ method: 'turn/completed', params: { turn: { id: 'mixed', status: 'completed' } } });
  const rows = [...w.document.querySelector('.execution-items').children];
  assert.deepEqual(rows.map(node => node.id), ['message-mixed-r1', 'message-mixed-note', 'message-mixed-r2', 'message-mixed-command', 'message-mixed-note2']);
  for (const id of ['mixed-note', 'mixed-note2', 'mixed-r1', 'mixed-r2']) assert.equal(w.document.getElementById('message-' + id).closest('details').open, false);
  assert.equal(w.document.getElementById('message-mixed-final').closest('details'), null);
  assert.equal(w.document.querySelectorAll('.execution-group').length, 1);
  assert.equal(w.document.querySelector('.execution-items').textContent.includes('最终结果'), false);
});

test('restored mixed activity keeps every original entry inside one completed log', async t => {
  const { w, click } = await app(t, (route, body) => route === '/rpc' && body.method === 'thread/resume' ? {
    thread: { id: 'thread-1', cwd: '/home/test/project', turns: [{ id: 'grouped-history', status: 'completed', items: [
      { id: 'hist-r1', type: 'reasoning', summary: ['第一段'] },
      { id: 'hist-note', type: 'agentMessage', text: '准备搜索' },
      { id: 'hist-r2', type: 'reasoning', summary: ['第二段'] },
      { id: 'hist-search', type: 'webSearch', status: 'completed' },
      { id: 'hist-r3', type: 'reasoning', summary: ['搜索后的分析'] },
      { id: 'hist-change', type: 'fileChange', status: 'completed', changes: [] },
      { id: 'hist-result', type: 'agentMessage', text: '最终历史回复' }
    ] }] }
  } : undefined);
  await click('history-button'); w.document.querySelector('.history-item>button').click(); await wait(15);
  const rows = [...w.document.querySelector('.execution-items').children];
  assert.deepEqual(rows.map(node => node.id), ['message-hist-r1', 'message-hist-note', 'message-hist-r2', 'message-hist-search', 'message-hist-r3', 'message-hist-change']);
  assert.equal(w.document.querySelector('.execution-group').open, false);
  assert.equal(w.document.getElementById('message-hist-result').closest('details'), null);
  assert.match(rows[0].textContent, /第一段/); assert.match(rows[2].textContent, /第二段/); assert.match(rows[4].textContent, /搜索后的分析/);
});

test('manual collapse survives streaming and automatic collapse happens only once', async t => {
  const { w } = await app(t);
  const emit = item => w.__testHandleEvent({ method: 'item/completed', params: { turnId: 'interleaved', item } });
  const rows = () => [...w.document.querySelector('.execution-items').children];
  w.__testHandleEvent({ method: 'turn/started', params: { turn: { id: 'interleaved' } } });
  emit({ id: 'intro', type: 'agentMessage', phase: 'commentary', text: '先检查项目' });
  emit({ id: 'first-cmd', type: 'commandExecution', command: 'inspect', status: 'completed', aggregatedOutput: 'first output' });
  const group = w.document.querySelector('.execution-group'); assert.equal(group.open, true);
  group.querySelector('summary').click(); assert.equal(group.open, false);
  emit({ id: 'middle', type: 'agentMessage', text: '发现原因，开始修复\n```sh\nnpm test\n```' });
  emit({ id: 'second-cmd', type: 'commandExecution', command: 'verify', status: 'completed', aggregatedOutput: 'second output' });
  assert.equal(w.document.querySelectorAll('.execution-group').length, 1); assert.equal(group.open, false);
  group.querySelector('summary').click(); assert.equal(group.open, true);
  emit({ id: 'first-cmd', type: 'commandExecution', status: 'completed', aggregatedOutput: 'updated first output' });
  emit({ id: 'middle', type: 'agentMessage', phase: 'commentary', text: '已修复，正在验证' });
  w.__testHandleEvent({ method: 'item/agentMessage/delta', params: { turnId: 'interleaved', itemId: 'middle', delta: '，请稍候' } });
  emit({ id: 'result', type: 'agentMessage', phase: 'final_answer', text: '验证完成' });
  assert.equal(group.open, true);
  w.__testHandleEvent({ method: 'turn/completed', params: { turn: { id: 'interleaved', status: 'completed' } } });
  assert.equal(group.open, false);
  group.querySelector('summary').click(); assert.equal(group.open, true);
  w.__testHandleEvent({ method: 'turn/completed', params: { turn: { id: 'interleaved', status: 'completed' } } });
  emit({ id: 'first-cmd', type: 'commandExecution', aggregatedOutput: 'late output' });
  assert.deepEqual(rows().map(node => node.id), ['message-intro', 'message-first-cmd', 'message-middle', 'message-second-cmd']);
  assert.equal(w.document.querySelector('.execution-group'), group); assert.equal(group.open, true); assert.equal(group.querySelector('details'), null);
  assert.match(group.textContent, /late output/); assert.match(rows()[2].textContent, /已修复，正在验证，请稍候/);
  assert.equal(w.document.getElementById('message-result').closest('details'), null);
  assert.equal(w.document.querySelectorAll('#message-middle').length, 1);
});

test('text-only interim messages remain in the completed log and explicit final text stays separate', async t => {
  const { w } = await app(t);
  const emit = item => w.__testHandleEvent({ method: 'item/completed', params: { turnId: 'text-only', item } });
  w.__testHandleEvent({ method: 'turn/started', params: { turn: { id: 'text-only' } } });
  w.__testHandleEvent({ method: 'item/agentMessage/delta', params: { turnId: 'text-only', itemId: 'text-first', delta: '执行前的说明' } });
  emit({ id: 'text-first', type: 'agentMessage', phase: 'commentary', text: '执行前的说明' });
  emit({ id: 'text-second', type: 'agentMessage', text: '执行中的补充\n```sh\nnpm test\n```' });
  emit({ id: 'text-final', type: 'agentMessage', phase: 'final_answer', text: '最终答复' });
  w.__testHandleEvent({ method: 'turn/completed', params: { turn: { id: 'text-only', status: 'completed' } } });
  assert.equal(w.document.querySelector('.execution-group').open, false);
  assert.deepEqual([...w.document.querySelector('.execution-items').children].map(node => node.id), ['message-text-first', 'message-text-second']);
  assert.deepEqual([...w.document.querySelector('.turn-answer').children].map(node => node.id), ['message-text-final']);
  assert.equal(w.document.querySelector('#message-text-second .code-block'), null);
  assert.match(w.document.querySelector('#message-text-second .message-content').textContent, /```sh\nnpm test\n```/);
});

test('running history restores an open process while interrupted history remains collapsed', async t => {
  const { w, click } = await app(t, (route, body) => route === '/rpc' && body.method === 'thread/resume' ? {
    thread: { id: 'thread-1', cwd: '/home/test/project', turns: ['interrupted', 'inProgress'].map((status, n) => ({ id: 'restored-' + n, status, items: [
      { id: 'restored-note-' + n, type: 'agentMessage', phase: 'commentary', text: '正在检查' },
      { id: 'restored-command-' + n, type: 'commandExecution', command: 'inspect', status: 'completed' },
      { id: 'restored-note2-' + n, type: 'agentMessage', text: '继续验证' },
      { id: 'restored-pending-' + n, type: 'commandExecution', command: 'verify', status: 'inProgress' }
    ] })) }
  } : undefined);
  await click('history-button'); w.document.querySelector('.history-item>button').click(); await wait(15);
  const groups = [...w.document.querySelectorAll('.execution-group')]; assert.equal(groups.length, 2);
  assert.deepEqual(groups.map(group => group.open), [false, true]);
  assert.equal(groups[0].querySelector('.execution-state').textContent, '已停止');
  assert.ok(groups[1].querySelector('.execution-state').textContent.startsWith('进行中 · 耗时 '));
  for (const node of w.document.querySelectorAll('.message.assistant')) assert.ok(node.closest('details'));
  w.__testHandleEvent({ method: 'item/commandExecution/outputDelta', params: { turnId: 'restored-1', itemId: 'restored-pending-1', delta: 'still running' } });
  assert.equal(w.document.querySelectorAll('.execution-group').length, 2);
  assert.match(groups[1].textContent, /still running/); assert.equal(groups[1].open, true);
  groups[0].querySelector('summary').click();
  w.__testHandleEvent({ method: 'turn/completed', params: { turn: { id: 'restored-1', status: 'completed' } } });
  assert.equal(groups[0].open, true); assert.equal(groups[1].open, false);
});

test('all tools and retry notices enter the process while fatal errors remain in the main conversation', async t => {
  const { w } = await app(t);
  w.__testHandleEvent({ method: 'turn/started', params: { turn: { id: 'visible-tools' } } });
  const types = ['fileChange', 'webSearch', 'mcpToolCall', 'dynamicToolCall'];
  for (const type of types) w.__testHandleEvent({ method: 'item/completed', params: { turnId: 'visible-tools', item: { id: 'visible-' + type, type, status: 'completed' } } });
  w.__testHandleEvent({ method: 'error', params: { turnId: 'visible-tools', message: '正在重试', willRetry: true } });
  w.__testHandleEvent({ method: 'item/started', params: { turnId: 'visible-tools', item: { id: 'visible-command', type: 'commandExecution', command: 'retry' } } });
  assert.equal(w.document.querySelector('.execution-group').open, true);
  w.__testHandleEvent({ method: 'error', params: { turnId: 'visible-tools', message: '重试失败', willRetry: false } });
  for (const type of types) assert.equal(w.document.getElementById('message-visible-' + type).closest('.execution-group').open, false);
  const retry = w.document.querySelector('.execution-items .message.error'); assert.ok(retry); assert.match(retry.textContent, /正在重试/);
  const error = w.document.querySelector('.turn-answer .message.error'); assert.ok(error); assert.match(error.textContent, /重试失败/); assert.equal(error.closest('details'), null);
  const group = w.document.querySelector('.execution-group'); assert.equal(group.open, false); assert.match(group.querySelector('.execution-state').textContent, /未完成/);
});

test('raw process text and final Markdown use different typography and preserve safe content', async t => {
  const { w } = await app(t);
  const emit = (method, item) => w.__testHandleEvent({ method, params: { turnId: 'stages', item } });
  w.__testHandleEvent({ method: 'turn/started', params: { turn: { id: 'stages' } } });
  const style = w.document.createElement('style');
  style.textContent = fs.readFileSync(path.join(assets, 'app.css'), 'utf8') + '\n' + fs.readFileSync(path.join(assets, 'chat.css'), 'utf8');
  w.document.head.append(style);
  const raw = '  **原始说明**\n\n    保留缩进\n<img src=x onerror=alert(1)>\n';
  emit('item/completed', { id: 'stages-intro', type: 'agentMessage', phase: 'commentary', text: raw });
  emit('item/started', { id: 'stages-thought', type: 'reasoning' });
  const group = w.document.querySelector('.execution-group'); assert.equal(group.open, true);
  w.__testHandleEvent({ method: 'item/reasoning/summaryTextDelta', params: { turnId: 'stages', itemId: 'stages-thought', summaryIndex: 0, delta: '**先验证假设**\n\n- 对照官方文档\n\n<img src=x onerror=alert(1)>' } });
  assert.equal(w.document.querySelector('#message-stages-intro .message-content').textContent, raw);
  assert.equal(w.document.querySelector('#message-stages-thought pre').textContent, '**先验证假设**\n\n- 对照官方文档\n\n<img src=x onerror=alert(1)>');
  assert.equal(group.querySelector('img'), null); assert.equal(group.querySelector('strong'), null);
  emit('item/completed', { id: 'stages-thought', type: 'reasoning', summary: ['**先验证假设**\n\n- 对照官方文档'] });
  emit('item/started', { id: 'stages-search', type: 'webSearch', query: 'Codex 官方文档' });
  assert.equal(group.open, true); assert.match(group.textContent, /Codex 官方文档/);
  emit('item/completed', { id: 'stages-search', type: 'webSearch', query: 'Codex 官方文档', action: { type: 'search', query: 'Codex 官方文档' } });
  emit('item/started', { id: 'stages-command', type: 'commandExecution', command: 'npm test', status: 'inProgress' });
  w.__testHandleEvent({ method: 'item/commandExecution/outputDelta', params: { turnId: 'stages', itemId: 'stages-command', delta: 'checks passed' } });
  assert.equal(group.open, true); assert.match(w.document.querySelector('#message-stages-command pre').textContent, /checks passed/);
  emit('item/completed', { id: 'stages-command', type: 'commandExecution', status: 'completed', exitCode: 0 });
  emit('item/completed', { id: 'stages-final', type: 'agentMessage', phase: 'final_answer', text: '**检查已通过**\n\n- 结果说明\n<img src=x onerror=alert(1)>' });
  w.__testHandleEvent({ method: 'turn/completed', params: { turn: { id: 'stages', status: 'completed' } } });
  assert.deepEqual([...group.querySelector('.execution-items').children].map(node => node.id), ['message-stages-intro', 'message-stages-thought', 'message-stages-search', 'message-stages-command']);
  const final = w.document.querySelector('#message-stages-final .message-content');
  assert.equal(w.document.getElementById('message-stages-final').closest('details'), null);
  assert.match(final.querySelector('strong').textContent, /检查已通过/); assert.match(final.querySelector('li').textContent, /结果说明/); assert.equal(final.querySelector('img'), null);
  const processStyle = w.getComputedStyle(w.document.querySelector('#message-stages-intro .message-content'));
  const finalStyle = w.getComputedStyle(final);
  assert.ok(parseFloat(processStyle.fontSize) < parseFloat(finalStyle.fontSize));
  assert.notEqual(processStyle.color, finalStyle.color);
  assert.equal(processStyle.whiteSpace, 'pre-wrap');
  assert.equal(w.getComputedStyle(w.document.querySelector('#message-stages-command pre')).maxHeight, 'none');
  assert.equal(group.open, false); assert.equal(group.querySelector('details'), null);
});

test('web actions and intervening notes remain in the original order in the same live process', async t => {
  const { w } = await app(t);
  w.__testHandleEvent({ method: 'turn/started', params: { turn: { id: 'web-actions' } } });
  const emit = item => w.__testHandleEvent({ method: 'item/completed', params: { turnId: 'web-actions', item } });
  emit({ id: 'query', type: 'webSearch', query: 'Android WebView', action: { type: 'search', query: 'Android WebView', queries: ['Android WebView', 'details summary'] } });
  emit({ id: 'page', type: 'webSearch', query: '', action: { type: 'openPage', url: 'https://example.test/docs' } });
  emit({ id: 'find', type: 'webSearch', query: '', action: { type: 'findInPage', url: 'https://example.test/docs', pattern: '<img src=x onerror=alert(1)>' } });
  const group = w.document.querySelector('.execution-group'); assert.equal(group.open, true);
  assert.equal(group.querySelector('.execution-count').textContent, '3 条');
  assert.equal(w.document.querySelector('#message-query pre').textContent, 'Android WebView\ndetails summary');
  assert.match(w.document.querySelector('#message-page .tool-summary').textContent, /打开网页/);
  assert.match(w.document.querySelector('#message-page pre').textContent, /https:\/\/example.test\/docs/);
  assert.match(w.document.querySelector('#message-find pre').textContent, /查找：<img/);
  assert.equal(group.querySelector('img'), null);
  emit({ id: 'web-note', type: 'agentMessage', phase: 'commentary', text: '找到相关内容，继续核对。' });
  emit({ id: 'query2', type: 'webSearch', query: 'follow-up' });
  emit({ id: 'query', type: 'webSearch', action: { type: 'search', queries: ['补充关键词'] } });
  assert.equal(w.document.querySelectorAll('.execution-group').length, 1); assert.equal(group.open, true);
  assert.deepEqual([...group.querySelector('.execution-items').children].map(node => node.id), ['message-query', 'message-page', 'message-find', 'message-web-note', 'message-query2']);
  assert.equal(w.document.getElementById('message-web-note').closest('details'), group);
  assert.match(group.textContent, /补充关键词/);
});

for (const type of ['reasoning', 'webSearch']) test('resuming active ' + type + ' opens its log until the whole turn finishes', async t => {
  const item = type === 'reasoning' ? { id: 'active-item', type, summary: ['正在比较方案'] } : { id: 'active-item', type, query: '正在搜索资料' };
  const { w, click } = await app(t, (route, body) => route === '/rpc' && body.method === 'thread/resume' ? {
    thread: { id: 'thread-1', cwd: '/home/test/project', turns: [{ id: 'active-stage', status: 'inProgress', items: [item] }] }
  } : undefined);
  await click('history-button'); w.document.querySelector('.history-item>button').click(); await wait(15);
  const group = w.document.querySelector('.execution-group'); assert.equal(group.open, true);
  assert.match(group.querySelector('.execution-state').textContent, /^进行中 · 耗时 \d+(?:秒|分\d+秒)$/);
  w.__testHandleEvent({ method: 'item/completed', params: { turnId: 'active-stage', item } });
  assert.match(group.querySelector('.execution-state').textContent, /^进行中 · 耗时 \d+(?:秒|分\d+秒)$/); assert.equal(group.open, true);
  w.__testHandleEvent({ method: 'turn/completed', params: { turn: { id: 'active-stage', status: 'completed' } } });
  assert.equal(w.document.querySelector('.execution-group'), group); assert.equal(group.open, false);
});

test('unphased final streaming becomes the main reply at completion while earlier text stays logged', async t => {
  const { w } = await app(t);
  const emit = item => w.__testHandleEvent({ method: 'item/completed', params: { turnId: 'legacy-live', item } });
  w.__testHandleEvent({ method: 'turn/started', params: { turn: { id: 'legacy-live' } } });
  emit({ id: 'legacy-note', type: 'agentMessage', text: '准备执行' });
  emit({ id: 'legacy-cmd', type: 'commandExecution', command: 'verify', status: 'completed' });
  w.__testHandleEvent({ method: 'item/agentMessage/delta', params: { turnId: 'legacy-live', itemId: 'legacy-answer', delta: '**验证通过**' } });
  const group = w.document.querySelector('.execution-group'); assert.equal(group.open, true);
  assert.ok(group.querySelector('#message-legacy-answer'));
  w.__testHandleEvent({ method: 'turn/completed', params: { turn: { id: 'legacy-live', status: 'completed' } } });
  assert.equal(group.open, false);
  assert.deepEqual([...group.querySelector('.execution-items').children].map(node => node.id), ['message-legacy-note', 'message-legacy-cmd']);
  assert.equal(w.document.getElementById('message-legacy-answer').closest('details'), null);
  assert.match(w.document.querySelector('#message-legacy-answer strong').textContent, /验证通过/);
});

test('late final metadata preserves streamed text and final-only turns hide the empty process', async t => {
  const { w } = await app(t);
  w.__testHandleEvent({ method: 'turn/started', params: { turn: { id: 'final-only' } } });
  w.__testHandleEvent({ method: 'item/agentMessage/delta', params: { turnId: 'final-only', itemId: 'late-final', delta: '**直接答复**' } });
  const node = w.document.getElementById('message-late-final'), group = w.document.querySelector('.execution-group');
  assert.equal(group.open, true); assert.equal(group.hidden, false);
  w.__testHandleEvent({ method: 'item/started', params: { turnId: 'final-only', item: { id: 'late-final', type: 'agentMessage', phase: 'final_answer', text: '' } } });
  assert.equal(w.document.getElementById('message-late-final'), node);
  assert.equal(node.closest('details'), null); assert.equal(group.hidden, true);
  assert.match(node.querySelector('strong').textContent, /直接答复/);
  w.__testHandleEvent({ method: 'turn/completed', params: { turn: { id: 'final-only', status: 'completed' } } });
  assert.equal(group.hidden, true); assert.equal(w.document.querySelectorAll('#message-late-final').length, 1);
});

test('a final-only reply without phase moves out of the process when the turn finishes', async t => {
  const { w } = await app(t);
  w.__testHandleEvent({ method: 'turn/started', params: { turn: { id: 'legacy-only' } } });
  w.__testHandleEvent({ method: 'item/agentMessage/delta', params: { turnId: 'legacy-only', itemId: 'legacy-only-answer', delta: '直接回复' } });
  w.__testHandleEvent({ method: 'turn/completed', params: { turn: { id: 'legacy-only', status: 'completed' } } });
  assert.equal(w.document.querySelector('.execution-group').hidden, true);
  assert.equal(w.document.getElementById('message-legacy-only-answer').closest('details'), null);
});

test('a note followed by a tool is not mistaken for a final answer on an interrupted turn', async t => {
  const { w } = await app(t);
  w.__testHandleEvent({ method: 'turn/started', params: { turn: { id: 'interrupted-log' } } });
  for (const item of [{ id: 'before-stop', type: 'agentMessage', text: '开始检查' }, { id: 'stopped-tool', type: 'commandExecution', command: 'inspect', status: 'inProgress' }]) {
    w.__testHandleEvent({ method: 'item/started', params: { turnId: 'interrupted-log', item } });
  }
  w.__testHandleEvent({ method: 'turn/completed', params: { turn: { id: 'interrupted-log', status: 'interrupted' } } });
  const group = w.document.querySelector('.execution-group'); assert.equal(group.open, false);
  assert.match(group.querySelector('.execution-state').textContent, /^已停止 · 耗时 \d+(?:秒|分\d+秒)$/);
  assert.ok(group.querySelector('#message-before-stop')); assert.equal(w.document.querySelector('.turn-answer').children.length, 0);
  group.querySelector('summary').click();
  w.__testHandleEvent({ method: 'item/commandExecution/outputDelta', params: { turnId: 'interrupted-log', itemId: 'stopped-tool', delta: 'late shutdown output' } });
  assert.equal(group.open, true); assert.match(group.textContent, /late shutdown output/);
});

test('partial unphased text stays in the process when a turn fails or is interrupted', async t => {
  const { w } = await app(t);
  for (const status of ['failed', 'interrupted']) {
    const turnId = 'partial-' + status;
    w.__testHandleEvent({ method: 'turn/started', params: { turn: { id: turnId } } });
    w.__testHandleEvent({ method: 'item/agentMessage/delta', params: { turnId, itemId: turnId + '-note', delta: '还在执行，尚未完成…' } });
    w.__testHandleEvent({ method: 'turn/completed', params: { turn: { id: turnId, status } } });
    const turn = w.document.querySelector('[data-turn-id="' + turnId + '"]');
    assert.equal(turn.querySelector('.execution-group').open, false);
    assert.ok(turn.querySelector('.execution-items #message-' + turnId + '-note'));
    assert.equal(turn.querySelector('.turn-answer').children.length, 0);
  }
});

test('command output retains the full stream beyond 100k even when the final snapshot is shorter', async t => {
  const { w } = await app(t);
  w.__testHandleEvent({ method: 'turn/started', params: { turn: { id: 'full-output' } } });
  const parts = ['开头\n' + 'line\n'.repeat(24000), '中间\n', '结尾\n'];
  for (const delta of parts) w.__testHandleEvent({ method: 'item/commandExecution/outputDelta', params: { turnId: 'full-output', itemId: 'full-cmd', delta } });
  const output = parts.join(''), pre = w.document.querySelector('#message-full-cmd pre');
  assert.equal(pre.textContent, output); assert.equal(w.document.querySelector('.execution-group').open, true);
  w.__testHandleEvent({ method: 'item/completed', params: { turnId: 'full-output', item: { id: 'full-cmd', type: 'commandExecution', status: 'completed', aggregatedOutput: output.slice(-1000) } } });
  assert.equal(pre.textContent, output);
  w.__testHandleEvent({ method: 'turn/completed', params: { turn: { id: 'full-output', status: 'completed' } } });
  assert.equal(w.document.querySelector('.execution-group').open, false); assert.equal(pre.textContent, output);
});

test('structured Todo plans group the chronological process and keep the final reply in the main conversation', async t => {
  const { w } = await app(t);
  const emit = (method, item) => w.__testHandleEvent({ method, params: { turnId: 'todo-turn', item } });
  const plan = steps => w.__testHandleEvent({ method: 'turn/plan/updated', params: { turnId: 'todo-turn', plan: steps } });
  w.__testHandleEvent({ method: 'turn/started', params: { turn: { id: 'todo-turn' } } });
  plan([{ step: '检查项目结构', status: 'completed' }, { step: '修改核心逻辑', status: 'inProgress' }, { step: '运行测试', status: 'pending' }]);
  const panel = w.document.querySelector('.todo-panel'), todos = () => [...panel.querySelectorAll('.todo-item')];
  assert.equal(panel.hidden, false); assert.equal(todos().length, 3);
  assert.deepEqual(todos().map(todo => todo.querySelector('.todo-title').textContent), ['检查项目结构', '修改核心逻辑', '运行测试']);
  assert.equal(todos()[0].open, false); assert.equal(todos()[1].open, true); assert.equal(todos()[2].open, false);
  emit('item/completed', { id: 'note', type: 'agentMessage', phase: 'commentary', text: '开始修改核心逻辑' });
  emit('item/started', { id: 'cmd', type: 'commandExecution', command: 'npm test' });
  w.__testHandleEvent({ method: 'item/commandExecution/outputDelta', params: { turnId: 'todo-turn', itemId: 'cmd', delta: '正在执行测试\n' } });
  assert.deepEqual([...todos()[1].querySelector('.todo-content').children].map(node => node.id), ['message-note', 'message-cmd']);
  assert.equal(w.document.querySelector('.execution-group').hidden, true);
  plan([{ step: '检查项目结构', status: 'completed' }, { step: '修改核心逻辑', status: 'completed' }, { step: '运行测试', status: 'inProgress' }]);
  assert.equal(todos()[1].open, false); assert.equal(todos()[2].open, true);
  emit('item/completed', { id: 'test-result', type: 'commandExecution', command: 'npm test', status: 'completed', aggregatedOutput: '通过' });
  assert.ok(todos()[2].querySelector('#message-test-result'));
  emit('item/completed', { id: 'final', type: 'agentMessage', phase: 'final_answer', text: '**全部完成**' });
  assert.equal(w.document.getElementById('message-final').closest('.todo-item'), null);
  assert.equal(w.document.querySelector('.turn-answer').textContent.includes('全部完成'), true);
  plan([{ step: '检查项目结构', status: 'completed' }, { step: '修改核心逻辑', status: 'completed' }, { step: '运行测试', status: 'completed' }]);
  w.__testHandleEvent({ method: 'turn/completed', params: { turn: { id: 'todo-turn', status: 'completed' } } });
  assert.equal(todos()[2].open, false); assert.match(panel.querySelector('.todo-panel-count').textContent, /3\/3/);
  todos()[1].querySelector('summary').click(); assert.equal(todos()[1].open, true);
  todos()[1].querySelector('summary').click(); assert.equal(todos()[1].open, false);
});

test('double-clicking expanded Todo content collapses it and preserves the manual choice', async t => {
  const { w } = await app(t);
  const event = (method, params) => w.__testHandleEvent({ method, params: { turnId: 'todo-double-click', ...params } });
  event('turn/started', { turn: { id: 'todo-double-click' } });
  const plan = status => event('turn/plan/updated', { plan: [{ step: '运行检查', status }] });
  plan('inProgress');
  event('item/completed', { item: { id: 'todo-double-click-note', type: 'agentMessage', phase: 'commentary', text: '检查输出内容' } });
  const todo = w.document.querySelector('.todo-item');
  assert.equal(todo.open, true);
  const doubleClick = new w.MouseEvent('dblclick', { bubbles: true, cancelable: true });
  w.document.getElementById('message-todo-double-click-note').dispatchEvent(doubleClick);
  assert.equal(doubleClick.defaultPrevented, true);
  assert.equal(todo.open, false);
  plan('inProgress');
  assert.equal(todo.open, false);
  todo.querySelector('summary').click();
  assert.equal(todo.open, true);
});

test('plan items in restored history create Todo cards, while turns without plans keep one execution log', async t => {
  const { w, click } = await app(t, (route, body) => route === '/rpc' && body.method === 'thread/resume' ? {
    thread: { id: 'thread-1', cwd: '/home/test/project', turns: [
      { id: 'planned-history', status: 'completed', items: [
        { id: 'history-plan', type: 'plan', text: '[x] 检查\n[ ] 修复' },
        { id: 'history-note', type: 'agentMessage', phase: 'commentary', text: '准备修复' },
        { id: 'history-command', type: 'commandExecution', command: 'edit', status: 'completed' },
        { id: 'history-result', type: 'agentMessage', phase: 'final_answer', text: '计划已完成' }
      ] },
      { id: 'plain-history', status: 'completed', items: [
        { id: 'plain-command', type: 'commandExecution', command: 'check', status: 'completed' },
        { id: 'plain-result', type: 'agentMessage', phase: 'final_answer', text: '普通结果' }
      ] }
    ] }
  } : undefined);
  await click('history-button'); w.document.querySelector('.history-item>button').click(); await wait(15);
  const planned = w.document.querySelector('[data-turn-id="planned-history"]');
  assert.equal(planned.querySelectorAll('.todo-item').length, 2); assert.equal(planned.querySelector('.todo-panel').hidden, false);
  assert.deepEqual([...planned.querySelectorAll('.todo-title')].map(node => node.textContent), ['检查', '修复']);
  assert.equal(planned.querySelector('#message-history-note').closest('.todo-item').querySelector('.todo-title').textContent, '修复');
  assert.equal(planned.querySelector('#message-history-result').closest('.todo-item'), null);
  const plain = w.document.querySelector('[data-turn-id="plain-history"]');
  assert.equal(plain.querySelector('.todo-panel').hidden, true); assert.equal(plain.querySelectorAll('.execution-group').length, 1);
  assert.equal(plain.querySelector('.execution-group').open, false); assert.equal(plain.querySelector('#message-plain-result').closest('.execution-group'), null);
});

test('text Todo plans replace deltas with completed text and keep separate item streams', async t => {
  const { w } = await app(t);
  const emit = (method, params) => w.__testHandleEvent({ method, params: { turnId: 'text-plan-items', ...params } });
  const titles = () => [...w.document.querySelectorAll('.todo-title')].map(node => node.textContent);
  emit('turn/started', { turn: { id: 'text-plan-items' } });
  emit('item/plan/delta', { itemId: 'plan-a', delta: '[~] 临时文本\n' });
  emit('item/completed', { item: { id: 'plan-a', type: 'plan', text: '[x] 检查\n' } });
  assert.deepEqual(titles(), ['检查']);
  assert.match(w.document.querySelector('.todo-panel-count').textContent, /1\/1/);
  emit('item/plan/delta', { itemId: 'plan-b', delta: '[~] 修复\n' });
  assert.deepEqual(titles(), ['修复']);
  emit('item/plan/delta', { itemId: 'plan-a', delta: '[~] 延迟输出\n' });
  emit('item/completed', { item: { id: 'plan-a', type: 'plan', text: '[x] 检查\n' } });
  assert.deepEqual(titles(), ['修复']);
  emit('item/completed', { item: { id: 'plan-b', type: 'plan', text: '[x] 修复\n' } });
  assert.match(w.document.querySelector('.todo-panel-count').textContent, /1\/1/);
  assert.equal(w.document.querySelector('.todo-item').open, false);
});

test('late activity stays with its original Todo when the plan changes, and post-plan notes return to chat', async t => {
  const { w } = await app(t);
  const event = (method, params) => w.__testHandleEvent({ method, params: { turnId: 'todo-reorder', ...params } });
  const plan = steps => event('turn/plan/updated', { plan: steps });
  event('turn/started', { turn: { id: 'todo-reorder' } });
  plan([{ step: '检查结构', status: 'inProgress' }, { step: '运行验证', status: 'pending' }]);
  event('item/started', { item: { id: 'delayed-command', type: 'commandExecution', command: 'check' } });
  const todos = () => [...w.document.querySelectorAll('.todo-item')];
  assert.equal(todos()[0].querySelector('.todo-title').textContent, '检查结构');
  plan([{ step: '运行验证', status: 'inProgress' }, { step: '检查结构', status: 'completed' }]);
  event('item/commandExecution/outputDelta', { itemId: 'delayed-command', delta: 'late output' });
  assert.equal(w.document.getElementById('message-delayed-command').closest('.todo-item').querySelector('.todo-title').textContent, '检查结构');
  plan([{ step: '运行验证', status: 'completed' }, { step: '检查结构', status: 'completed' }]);
  event('item/completed', { item: { id: 'post-plan-note', type: 'agentMessage', phase: 'commentary', text: '**计划完成**' } });
  const note = w.document.getElementById('message-post-plan-note');
  assert.equal(note.closest('.todo-item'), null);
  assert.equal(note.closest('.turn-answer'), w.document.querySelector('.turn-answer'));
  assert.equal(note.querySelector('.message-content strong').textContent, '计划完成');
  assert.equal(w.document.querySelector('.todo-panel-current').textContent, '');
});

test('long Todo command output stays readable and the conversation can scroll through its final line', async t => {
  const { w } = await app(t);
  const style = w.document.createElement('style');
  style.textContent = fs.readFileSync(path.join(assets, 'app.css'), 'utf8') + '\n' + fs.readFileSync(path.join(assets, 'chat.css'), 'utf8');
  w.document.head.append(style);
  const event = (method, params) => w.__testHandleEvent({ method, params: { turnId: 'todo-long-output', ...params } });
  event('turn/started', { turn: { id: 'todo-long-output' } });
  event('turn/plan/updated', { plan: [{ step: '执行并检查长输出', status: 'inProgress' }] });
  event('item/started', { item: { id: 'long-todo-command', type: 'commandExecution', command: 'run-long-check' } });
  const output = Array.from({ length: 900 }, (_, index) => '输出行 ' + index).join('\n') + '\nTODO_LAST_LINE_VISIBLE';
  event('item/commandExecution/outputDelta', { itemId: 'long-todo-command', delta: output });
  const todo = w.document.querySelector('.todo-item'), content = todo.querySelector('.todo-content'), pre = content.querySelector('.tool-content');
  assert.equal(pre.textContent, output);
  assert.match(pre.textContent.split('\n').at(-1), /TODO_LAST_LINE_VISIBLE/);
  const rawStyle = w.getComputedStyle(pre);
  assert.equal(rawStyle.maxHeight, 'none');
  assert.equal(rawStyle.overflow, 'visible');
  assert.ok(rawStyle.lineHeight === '1.8' || parseFloat(rawStyle.lineHeight) > parseFloat(rawStyle.fontSize));
  assert.equal(w.getComputedStyle(w.document.getElementById('messages')).overflow, 'auto');
  event('item/completed', { item: { id: 'long-todo-command', type: 'commandExecution', command: 'run-long-check', status: 'completed', aggregatedOutput: output } });
  event('turn/plan/updated', { plan: [{ step: '执行并检查长输出', status: 'completed' }] });
  event('turn/completed', { turn: { id: 'todo-long-output', status: 'completed' } });
  assert.equal(todo.querySelector('.tool-content').textContent.split('\n').at(-1), 'TODO_LAST_LINE_VISIBLE');
  assert.equal(todo.querySelector('.tool-message'), w.document.getElementById('message-long-todo-command'));
});
