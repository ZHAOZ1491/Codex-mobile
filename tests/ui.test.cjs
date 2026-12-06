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
  const w = dom.window, requests = [];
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
        if (route === '/status') response = { app: 'codex-termux-app', version: '2.4.1', providerManagement: true, fileTransfer: true, packages:{manager:'apt',persistent:true,automaticInstall:true},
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
    startCore() {}, copy() {}, openUrl() {}, pickImage() {}, pickFiles() {}, pickDirectory() {}, downloadFile() {}, storagePermissions() {}
  };
  t.after(() => w.close()); w.eval(script + '\nwindow.__testHandleEvent = handleEvent;'); await wait(15);
  return { w, requests, click: async id => { w.document.getElementById(id).click(); await wait(15); } };
}

test('mobile navigation, connection status and feature entry points are wired', async t => {
  const { w } = await app(t);
  assert.equal(w.document.getElementById('connection-label').textContent, '已连接');
  assert.equal(w.document.getElementById('workspace-label').textContent, '~/project');
  assert.equal(w.document.querySelectorAll('.tool-card').length, 20);
  w.document.querySelector('[data-view="tools"]').click();
  assert.ok(w.document.getElementById('view-tools').classList.contains('active'));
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

test('HyperOS native permission status is shown separately from the self-drawn fallback',async t=>{
  const{w,click}=await app(t);let opened=0;
  const settings={nativeCapsule:true,nativeCapsuleSupported:true,nativeCapsulePlatform:'xiaomi',nativeFocusProtocol:3,nativeCapsulePermission:'denied',overlayEnabled:true,overlayPermission:true,notificationsEnabled:true};
  w.Native.presentationSettings=()=>JSON.stringify(settings);w.Native.nativeNotificationSettings=()=>{opened++;};
  w.document.querySelector('[data-view="settings"]').click();
  const hint=w.document.getElementById('native-capsule-hint'),overlay=w.document.getElementById('overlay-permission');
  assert.match(hint.textContent,/澎湃焦点通知协议 3/);assert.match(hint.textContent,/尚未允许.*厂商/s);assert.match(overlay.textContent,/自绘备用/);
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

test('terminal tool actions forward exact arguments without shell interpolation', async t => {
  const { w, requests, click } = await app(t);
  w.document.getElementById('custom-args').value = 'exec "hello world; $(touch nope)"';
  await click('custom-run');
  const request = requests.find(r => r.route === '/terminal/start');
  assert.deepEqual(request.body.args, ['exec', 'hello world; $(touch nope)']);
  assert.equal(request.body.mode, 'codex');
  assert.ok(w.document.getElementById('view-terminal').classList.contains('active'));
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
  w.__testHandleEvent({ method: 'item/agentMessage/delta', params: { itemId: 'file-link', delta: '[下载压缩包](./result.zip)' } });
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

test('many tool steps share one collapsed process group and the final answer remains separate', async t => {
  const { w, click } = await app(t);
  w.document.getElementById('prompt').value = '分析项目'; await click('send-button');
  w.__testHandleEvent({ method: 'turn/started', params: { turn: { id: 'turn-1' } } });
  for (let i = 0; i < 30; i++) w.__testHandleEvent({ method: 'item/completed', params: { turnId: 'turn-1', item: {
    id: 'cmd-' + i, type: 'commandExecution', command: 'read file-' + i, aggregatedOutput: 'long output\n'.repeat(100), status: 'completed'
  } } });
  w.__testHandleEvent({ method: 'item/started', params: { turnId: 'turn-1', item: { id: 'answer', type: 'agentMessage', phase: 'final_answer', text: '' } } });
  w.__testHandleEvent({ method: 'item/agentMessage/delta', params: { turnId: 'turn-1', itemId: 'answer', delta: '最终回复' } });
  w.__testHandleEvent({ method: 'turn/completed', params: { turn: { id: 'turn-1', status: 'completed' } } });
  const group = w.document.querySelector('.execution-group');
  assert.equal(w.document.querySelectorAll('.execution-group').length, 1); assert.equal(group.open, false);
  assert.equal(group.querySelectorAll('.tool-message').length, 30);
  assert.match(group.querySelector('summary').textContent, /执行过程 · 30 项/);
  assert.match(group.querySelector('.execution-state').textContent, /已完成/);
  assert.equal(w.document.getElementById('message-answer').closest('.execution-group'), null);
  assert.equal(w.document.querySelector('.turn-answer').textContent.includes('long output'), false);
});

test('commentary and reasoning stay folded while final text streams and user expansion is retained', async t => {
  const { w } = await app(t);
  w.__testHandleEvent({ method: 'turn/started', params: { turn: { id: 'turn-live' } } });
  w.__testHandleEvent({ method: 'item/started', params: { turnId: 'turn-live', item: { id: 'progress', type: 'agentMessage', phase: 'commentary', text: '' } } });
  w.__testHandleEvent({ method: 'item/agentMessage/delta', params: { turnId: 'turn-live', itemId: 'progress', delta: '正在查看项目文件…' } });
  w.__testHandleEvent({ method: 'item/reasoning/summaryTextDelta', params: { turnId: 'turn-live', itemId: 'reasoning', summaryIndex: 0, delta: '比较几种处理方式' } });
  const group = w.document.querySelector('.execution-group'); assert.equal(group.open, false);
  assert.ok(w.document.getElementById('message-progress').closest('.execution-items'));
  assert.match(group.textContent, /比较几种处理方式/);
  assert.equal(w.document.getElementById('turn-status-text').textContent.includes('比较'), false);
  group.querySelector('summary').click(); assert.equal(group.open, true);
  w.__testHandleEvent({ method: 'item/commandExecution/outputDelta', params: { turnId: 'turn-live', itemId: 'command-live', delta: 'output one' } });
  w.__testHandleEvent({ method: 'item/commandExecution/outputDelta', params: { turnId: 'turn-live', itemId: 'command-live', delta: ' output two' } });
  assert.equal(group.open, true);
  assert.equal(group.querySelectorAll('.tool-message').length, 2);
  assert.match(w.document.getElementById('message-command-live').textContent, /output one output two/);
  w.__testHandleEvent({ method: 'item/completed', params: { turnId: 'turn-live', item: { id: 'final', type: 'agentMessage', phase: 'final_answer', text: '已完成' } } });
  assert.ok(w.document.getElementById('message-final').closest('.turn-answer'));
});

test('resumed history groups each turn and folds legacy interim text before tool activity', async t => {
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
  for (const group of w.document.querySelectorAll('.execution-group')) { assert.equal(group.open, false); assert.match(group.textContent, /准备执行/); }
  assert.ok(w.document.getElementById('message-result-1').closest('.turn-answer'));
  assert.equal(w.document.querySelector('.turn-answer').textContent.includes('准备执行'), false);
});

test('failed tools remain inspectable inside the collapsed group with a compact failure label', async t => {
  const { w } = await app(t);
  w.__testHandleEvent({ method: 'turn/started', params: { turn: { id: 'failed-turn' } } });
  w.__testHandleEvent({ method: 'item/completed', params: { turnId: 'failed-turn', item: { id: 'failed-tool', type: 'commandExecution', command: 'test', status: 'completed', exitCode: 1, aggregatedOutput: 'Test assertion failed' } } });
  w.__testHandleEvent({ method: 'turn/completed', params: { turn: { id: 'failed-turn', status: 'completed' } } });
  const group = w.document.querySelector('.execution-group'); assert.equal(group.open, false); assert.match(group.querySelector('.execution-state').textContent, /失败记录/);
  group.querySelector('summary').click(); w.document.querySelector('.tool-message summary').click();
  assert.match(w.document.querySelector('.tool-message pre').textContent, /Test assertion failed/);
});

test('adjacent live thinking shares one step and delayed updates preserve the tool order and expansion', async t => {
  const { w } = await app(t);
  const emit = (method, item) => w.__testHandleEvent({ method, params: { turnId: 'ordered', item } });
  emit('turn/started', undefined);
  const think = (id, text) => emit('item/completed', { id, type: 'reasoning', summary: [text] });
  think('think-a', '先检查输入'); think('think-b', '再选择方案');
  const rows = () => [...w.document.querySelector('.execution-items').children];
  assert.equal(rows().length, 1); const first = rows()[0]; first.open = true;
  emit('item/started', { id: 'ordered-cmd', type: 'commandExecution', command: '检查文件' });
  think('think-c', '根据输出调整'); think('think-d', '准备验证');
  emit('item/completed', { id: 'ordered-search', type: 'webSearch', status: 'completed' });
  think('think-e', '核对资料');
  w.__testHandleEvent({ method: 'item/reasoning/summaryTextDelta', params: { turnId: 'ordered', itemId: 'think-b', summaryIndex: 0, delta: '，保留细节' } });
  emit('item/completed', { id: 'ordered-cmd', type: 'commandExecution', command: '检查文件', status: 'completed', aggregatedOutput: 'ok' });
  assert.deepEqual(rows().map(node => node.matches('.thought-step') ? '思考' : node.id), ['思考', 'message-ordered-cmd', '思考', 'message-ordered-search', '思考']);
  assert.equal(rows()[0], first); assert.equal(first.open, true);
  assert.match(first.textContent, /先检查输入/); assert.match(first.textContent, /再选择方案，保留细节/);
  assert.match(rows()[2].textContent, /根据输出调整/); assert.match(rows()[2].textContent, /准备验证/);
  assert.equal(w.document.querySelectorAll('#message-think-b').length, 1);
});

test('commentary joins adjacent reasoning without crossing a command and final text stays separate', async t => {
  const { w } = await app(t);
  const emit = item => w.__testHandleEvent({ method: 'item/completed', params: { turnId: 'mixed', item } });
  emit({ id: 'mixed-r1', type: 'reasoning', summary: ['分析输入'] });
  emit({ id: 'mixed-note', type: 'agentMessage', phase: 'commentary', text: '接下来执行检查' });
  emit({ id: 'mixed-r2', type: 'reasoning', content: ['补充判断'] });
  emit({ id: 'mixed-command', type: 'commandExecution', command: 'run check', status: 'completed' });
  emit({ id: 'mixed-note2', type: 'agentMessage', phase: 'commentary', text: '检查完成，准备结果' });
  emit({ id: 'mixed-final', type: 'agentMessage', phase: 'final_answer', text: '最终结果' });
  const rows = [...w.document.querySelector('.execution-items').children];
  assert.equal(rows.length, 3); assert.match(rows[0].textContent, /分析输入.*接下来执行检查.*补充判断/s);
  assert.equal(rows[1].id, 'message-mixed-command'); assert.match(rows[2].textContent, /检查完成/);
  assert.equal(w.document.querySelector('.turn-answer').textContent.includes('最终结果'), true);
  assert.equal(w.document.querySelector('.execution-items').textContent.includes('最终结果'), false);
});

test('restored thinking uses the same adjacent groups and keeps legacy notes in their original positions', async t => {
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
  assert.equal(rows.length, 4); assert.match(rows[0].textContent, /第一段.*准备搜索.*第二段/s);
  assert.equal(rows[1].id, 'message-hist-search'); assert.match(rows[2].textContent, /搜索后的分析/);
  assert.equal(rows[3].id, 'message-hist-change'); assert.match(w.document.querySelector('.turn-answer').textContent, /最终历史回复/);
});
