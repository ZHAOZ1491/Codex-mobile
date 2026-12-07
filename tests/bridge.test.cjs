'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createBridge, locateCodex } = require('../app/src/main/assets/bridge.cjs');
const TEMP = require('node:os').tmpdir();

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(TEMP, 'codex-app-test-'));
  const project = path.join(root, 'project');
  await fs.mkdir(project);
  const bridge = await createBridge({ home: root, workspace: project });
  t.after(async () => { await bridge.close(); await fs.rm(root, { recursive: true, force: true }); });
  const call = async (route, body, extra = {}) => {
    const response = await fetch('http://127.0.0.1:' + bridge.port + route, {
      method: body === undefined ? 'GET' : 'POST', headers: { authorization: 'Bearer ' + bridge.token, 'content-type': 'application/json', ...extra },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    return { status: response.status, body: await response.json() };
  };
  return { root, project, bridge, call };
}
async function waitFor(fn, predicate, timeout = 5000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { const result = await fn(); if (predicate(result)) return result; await new Promise(r => setTimeout(r, 50)); }
  throw new Error('Condition was not reached within ' + timeout + 'ms');
}

test('local bridge rejects missing tokens, browser origins and invalid JSON bodies', async t => {
  const { bridge, call } = await fixture(t);
  const response = await fetch('http://127.0.0.1:' + bridge.port + '/status');
  assert.equal(response.status, 401);
  assert.equal((await call('/status', undefined, { origin: 'https://untrusted.example' })).status, 403);
  assert.equal((await call('/rpc', null)).status, 400);
  const status = await call('/status');
  assert.equal(status.body.app, 'codex-termux-app');
  assert.ok(!JSON.stringify(status.body).includes(bridge.token));
});

test('file editor round-trips Unicode, preserves permissions and rejects stale changes', async t => {
  const { project, call } = await fixture(t);
  await fs.writeFile(path.join(project, '代码.txt'), '原始内容\n', { mode: 0o740 });
  await fs.chmod(path.join(project, '代码.txt'), 0o740);
  const opened = await call('/file?path=' + encodeURIComponent('代码.txt'));
  assert.equal(opened.body.text, '原始内容\n');
  const saved = await call('/file', { path: '代码.txt', text: '修改后的中文 👋\n', hash: opened.body.hash });
  assert.equal(saved.status, 200);
  assert.equal(await fs.readFile(path.join(project, '代码.txt'), 'utf8'), '修改后的中文 👋\n');
  assert.equal((await fs.stat(path.join(project, '代码.txt'))).mode & 0o777, 0o740);
  assert.equal((await call('/file', { path: '代码.txt', text: 'stale', hash: opened.body.hash })).status, 409);
  assert.equal((await call('/file', { path: 'new.txt', text: 'new', hash: null })).status, 200);
  assert.equal((await call('/file', { path: 'new.txt', text: 'overwrite', hash: null })).status, 409);
  assert.ok(!(await fs.readdir(project)).some(name => name.includes('.codex-app-')));
});

test('native activity polling works without a WebView and requires the local token',async t=>{
 const{bridge,call}=await fixture(t);bridge.emit({method:'turn/started',params:{threadId:'background',turn:{id:'turn'}}});
 bridge.emit({method:'item/started',params:{threadId:'background',turnId:'turn',item:{type:'commandExecution',command:'private command'}}});
  const current=await call('/activity');assert.equal(current.body.active,1);assert.equal(current.body.current.label,'执行命令中');assert.equal(current.body.current.stage,'executing');assert.ok(!JSON.stringify(current.body).includes('private command'));
 const denied=await fetch('http://127.0.0.1:'+bridge.port+'/activity');assert.equal(denied.status,401);
 bridge.emit({method:'turn/completed',params:{threadId:'background',turn:{id:'turn',status:'completed'}}});
 const done=await call('/activity');assert.equal(done.body.active,0);assert.equal(done.body.completions.length,1);assert.equal((await call('/activity')).body.sequence,done.body.sequence);
});

test('the interrupt route marks the turn before a racing natural completion arrives',async t=>{
 const{bridge,call}=await fixture(t);
 bridge.emit({method:'turn/started',params:{threadId:'manual-thread',turn:{id:'manual-turn'}}});
 bridge.rpc.request=async(method,params)=>{
   assert.equal(method,'turn/interrupt');
   bridge.emit({method:'turn/completed',params:{threadId:params.threadId,turn:{id:params.turnId,status:'completed'}}});
   return {};
 };
 assert.equal((await call('/rpc',{method:'turn/interrupt',params:{threadId:'manual-thread',turnId:'manual-turn'}})).status,200);
 const done=(await call('/activity')).body.completions[0];assert.equal(done.manualStop,true);assert.equal(done.status,'completed');
});

test('closing a running terminal reports manual termination through activity polling',async t=>{
 const{call}=await fixture(t);
 const started=await call('/terminal/start',{mode:'shell',command:'printf "CLOSE_READY\\n"; while :; do sleep 1; done'});
 const id=started.body.id;await waitFor(()=>call('/terminal/poll?id='+id),r=>r.body.data.includes('CLOSE_READY'));
 assert.equal((await call('/terminal/stop',{id})).status,200);
 const result=await waitFor(()=>call('/activity'),r=>r.body.completions.some(done=>done.id==='terminal:'+id));
 const done=result.body.completions.find(done=>done.id==='terminal:'+id);assert.equal(done.manualStop,true);assert.equal(done.status,'interrupted');
});

test('project boundaries include canonical symlink targets for reads and writes', async t => {
  const { root, project, call } = await fixture(t);
  const outside = path.join(root, 'outside.txt'); await fs.writeFile(outside, 'private');
  await fs.symlink(outside, path.join(project, 'link.txt'));
  assert.equal((await call('/file?path=../outside.txt')).status, 403);
  assert.equal((await call('/file?path=link.txt')).status, 403);
  assert.equal((await call('/file', { path: '../escape.txt', text: 'no', hash: null })).status, 403);
  assert.equal((await call('/files?path=..')).status, 403);
  assert.equal(await fs.readFile(outside, 'utf8'), 'private');
});

test('binary and oversized files stay out of the text editor', async t => {
  const { project, call } = await fixture(t);
  await fs.writeFile(path.join(project, 'binary'), Buffer.from([0, 1, 2]));
  await fs.writeFile(path.join(project, 'large'), Buffer.alloc(1024 * 1024 + 1, 65));
  assert.equal((await call('/file?path=binary')).status, 400);
  assert.equal((await call('/file?path=large')).status, 413);
});

test('config editing uses the selected home, detects conflicts and keeps a backup', async t => {
  const { root, call } = await fixture(t);
  const original = await call('/config'); assert.equal(original.body.hash, null);
  const first = await call('/config', { text: 'model = "first"\n', hash: null }); assert.equal(first.status, 200);
  const second = await call('/config', { text: 'model = "second"\n', hash: first.body.hash }); assert.equal(second.status, 200);
  const entries = await fs.readdir(path.join(root, '.codex'));
  const backup = entries.find(name => name.startsWith('config.toml.app-backup-'));
  assert.ok(backup); assert.equal(await fs.readFile(path.join(root, '.codex', backup), 'utf8'), 'model = "first"\n');
  assert.equal((await call('/config', { text: 'stale', hash: first.body.hash })).status, 409);
});

test('event long-poll wakes on notification and resumes from a cursor', async t => {
  const { bridge, call } = await fixture(t);
  const pending = call('/events?after=0');
  bridge.emit({ method: 'test/one', params: { text: '中文 👋' } });
  const first = await pending;
  assert.equal(first.body.events[0].params.text, '中文 👋');
  bridge.emit({ method: 'test/two', params: {} });
  const second = await call('/events?after=' + first.body.cursor);
  assert.equal(second.body.events.length, 1);
  assert.equal(second.body.events[0].method, 'test/two');
});

test('PTY supports live output, resizing, keyboard input and exit status', async t => {
  const { call } = await fixture(t);
  const started = await call('/terminal/start', { mode: 'shell', cols: 60, rows: 20,
    command: 'printf "READY\\n"; IFS= read -r value; printf "GOT:%s\\n" "$value"; stty size' });
  assert.equal(started.status, 200);
  const id = started.body.id;
  await waitFor(() => call('/terminal/poll?id=' + id), r => r.body.data.includes('READY'));
  const resized = await call('/terminal/resize', { id, cols: 66, rows: 19 });
  assert.equal(resized.status, 200, JSON.stringify(resized.body));
  assert.equal((await call('/terminal/input', { id, data: 'hello world\r' })).status, 200);
  const result = await waitFor(() => call('/terminal/poll?id=' + id), r => r.body.exit !== null);
  assert.match(result.body.data, /GOT:hello world/);
  assert.match(result.body.data, /19 66/);
  assert.equal(result.body.exit, 0);
  assert.equal((await call('/terminal/stop', { id })).status, 200);
  assert.equal((await call('/terminal/poll?id=' + id)).status, 404);
});

test('PTY forwards Ctrl-C to the foreground command', async t => {
  const { call } = await fixture(t);
  const started = await call('/terminal/start', { mode: 'shell', command: 'trap \'printf "INTERRUPTED\\n"; exit 0\' INT; printf "WAITING\\n"; while :; do sleep 1; done' });
  const id = started.body.id;
  await waitFor(() => call('/terminal/poll?id=' + id), r => r.body.data.includes('WAITING'));
  await call('/terminal/input', { id, data: '\u0003' });
  const result = await waitFor(() => call('/terminal/poll?id=' + id), r => r.body.exit !== null);
  assert.match(result.body.data, /INTERRUPTED/);
  assert.equal(result.body.exit, 0);
  const done=(await call('/activity')).body.completions.find(done=>done.id==='terminal:'+id);
  assert.equal(done.manualStop,true);assert.equal(done.status,'completed');
});

test('installed Codex core completes JSON-RPC initialization and local session listing', async t => {
  try { locateCodex(); } catch { t.skip('Codex Termux is not installed'); return; }
  const { call } = await fixture(t);
  const result = await call('/rpc', { method: 'thread/list', params: { limit: 1, archived: false, sortKey: 'updated_at' } });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.ok(Array.isArray(result.body.data));
  const started = await call('/terminal/start', { args: ['--version'] });
  const output = await waitFor(() => call('/terminal/poll?id=' + started.body.id), r => r.body.exit !== null);
  assert.equal(output.body.exit, 0);
  assert.match(output.body.data, /codex-cli \d/);
});

test('original interactive Codex paints correctly through a real xterm terminal parser', async t => {
  try { locateCodex(); } catch { t.skip('Codex Termux is not installed'); return; }
  const { Terminal } = require('@xterm/headless');
  const { project, bridge } = await fixture(t);
  const terminal = new Terminal({ cols: 65, rows: 22, allowProposedApi: true });
  t.after(() => terminal.dispose());
  const id = bridge.terminals.start({ cwd: project, cols: 65, rows: 22, args: [] }).id;
  let writes = Promise.resolve(), cursor = 0;
  terminal.onData(data => { writes = writes.then(() => bridge.terminals.input(id, data)); });
  await waitFor(async () => {
    const output = bridge.terminals.poll(id, cursor); cursor = output.cursor;
    if (output.data) await new Promise(resolve => terminal.write(output.data, resolve));
    assert.equal(output.exit, null, 'Interactive core exited before rendering');
    const lines = [];
    for (let y = 0; y < terminal.buffer.active.length; y++) lines.push(terminal.buffer.active.getLine(y)?.translateToString(true) || '');
    return lines.join('\n');
  }, screen => /Codex|登录|Sign in|信任/.test(screen), 7000);
  await writes;
});
