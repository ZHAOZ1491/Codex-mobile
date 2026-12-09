'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { createBridge, ProviderStore, providerUrl, locateCodex } = require('../app/src/main/assets/bridge.cjs');
const TEMP = require('node:os').tmpdir();
const sample = { name: '测试第三方接口', baseUrl: 'https://example.test/v1/responses', apiKey: 'test-provider-key-only', model: 'test-model', revision: 0 };

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(TEMP, 'codex-provider-test-'));
  const bridge = await createBridge({ home: root, workspace: root });
  t.after(async () => { await bridge.close(); await fs.rm(root, { recursive: true, force: true }); });
  const call = async (route, body) => {
    const response = await fetch('http://127.0.0.1:' + bridge.port + route, { method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: 'Bearer ' + bridge.token, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  return { root, bridge, call };
}
async function remote(t, handler) {
  const server = http.createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  return 'http://127.0.0.1:' + server.address().port + '/v1';
}

test('provider URLs normalize common pasted addresses and reject unsuitable URLs', () => {
  assert.equal(providerUrl('https://example.test'), 'https://example.test/v1');
  assert.equal(providerUrl('https://example.test/custom/responses/'), 'https://example.test/custom');
  assert.equal(providerUrl('https://example.test/v1/models'), 'https://example.test/v1');
  assert.throws(() => providerUrl('https://user:secret@example.test/v1'));
  assert.throws(() => providerUrl('https://example.test/v1?key=secret'));
  assert.throws(() => providerUrl('file:///etc/passwd'));
  assert.throws(() => providerUrl('https://example.test/v1/chat/completions'), /Responses/);
});

test('profiles save privately, survive restart and never return their keys', async t => {
  const { root, bridge, call } = await fixture(t);
  const configDir = path.join(root, '.codex'); await fs.mkdir(configDir);
  const originalConfig = '# existing user configuration\nmodel = "keep-this"\n';
  await fs.writeFile(path.join(configDir, 'config.toml'), originalConfig);
  const result = await call('/providers/save', sample);
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.providers[0].baseUrl, 'https://example.test/v1');
  assert.equal(result.body.providers[0].hasKey, true);
  assert.ok(!JSON.stringify(result.body).includes(sample.apiKey));
  const status = await call('/status'); assert.ok(!JSON.stringify(status.body).includes(sample.apiKey));
  const filename = path.join(root, '.local/share/codex-termux-app/providers.json');
  assert.equal((await fs.stat(filename)).mode & 0o777, 0o600);
  assert.equal((await fs.stat(path.dirname(filename))).mode & 0o777, 0o700);
  const loaded = await new ProviderStore(path.dirname(filename)).load();
  assert.equal(loaded.active().id, result.body.activeId);
  assert.equal(loaded.runtime().env[Object.keys(loaded.runtime().env)[0]], sample.apiKey);
  assert.ok(!JSON.stringify(bridge.providers.runtime().args).includes(sample.apiKey));
  assert.equal(await fs.readFile(path.join(configDir, 'config.toml'), 'utf8'), originalConfig);
});

test('editing preserves a masked key, allows replacement and clearing, and rejects stale forms', async t => {
  const { call } = await fixture(t);
  const first = (await call('/providers/save', sample)).body;
  const id = first.activeId;
  const edited = await call('/providers/save', { ...sample, id, apiKey: '', model: 'next-model', revision: 1 });
  assert.equal(edited.status, 200); assert.equal(edited.body.providers[0].hasKey, true);
  const stale = await call('/providers/save', { ...sample, id, revision: 1 }); assert.equal(stale.status, 409);
  const cleared = await call('/providers/save', { ...sample, id, apiKey: '', clearKey: true, revision: 2 });
  assert.equal(cleared.status, 200); assert.equal(cleared.body.providers[0].hasKey, false);
  const replaced = await call('/providers/save', { ...sample, id, apiKey: 'replacement-test-only', revision: 3 });
  assert.equal(replaced.body.providers[0].hasKey, true);
});

test('multiple providers can be switched and removed without changing the original core config', async t => {
  const { bridge, call } = await fixture(t);
  const a = (await call('/providers/save', sample)).body.activeId;
  const second = await call('/providers/save', { ...sample, name: '第二接口', revision: 1, activate: false });
  const b = second.body.providers.find(p => p.id !== a).id;
  assert.equal(second.body.activeId, a);
  assert.equal((await call('/providers/activate', { id: b, revision: 2 })).body.activeId, b);
  assert.ok(bridge.providers.runtime().args.includes('model_provider="' + bridge.providers.providerId(b) + '"'));
  assert.equal((await call('/providers/delete', { id: b, revision: 3 })).body.activeId, null);
  assert.ok(!bridge.providers.runtime().args.some(arg => arg.startsWith('model_provider=')));
  assert.equal((await call('/providers/activate', { id: a, revision: 4 })).body.activeId, a);
  assert.equal((await call('/providers/activate', { id: null, revision: 5 })).body.activeId, null);
});

test('provider changes are blocked while a chat turn is active', async t => {
  const { bridge, call } = await fixture(t);
  await call('/providers/save', sample);
  bridge.rpc.activeTurns.add('running-turn');
  const blocked = await call('/providers/activate', { id: null, revision: 1 });
  assert.equal(blocked.status, 409); assert.match(blocked.body.error, /任务正在执行/);
  assert.notEqual(bridge.providers.active(), null);
});

test('an inactive provider can be saved during a running turn without switching or restarting the core', async t => {
  const { bridge, call } = await fixture(t);
  const activeId = (await call('/providers/save', sample)).body.activeId;
  bridge.rpc.activeTurns.add('running-turn');
  const before = await call('/status');
  const saved = await call('/providers/save', { ...sample, name: '稍后使用的接口', revision: 1, activate: false });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.activeId, activeId);
  assert.equal(saved.body.providers.length, 2);
  assert.equal(bridge.rpc.activeTurns.has('running-turn'), true);
  const after = await call('/status');
  assert.equal(after.body.eventCursor, before.body.eventCursor);
  const activateWhileBusy = await call('/providers/activate', { id: saved.body.providers.find(p => p.id !== activeId).id, revision: 2 });
  assert.equal(activateWhileBusy.status, 409);
});

test('model discovery uses the saved key and reports authentication errors without echoing secrets', async t => {
  let authorization, requests = 0, deny = false;
  const baseUrl = await remote(t, (req, res) => {
    requests++; authorization = req.headers.authorization;
    assert.equal(req.url, '/v1/models');
    res.setHeader('Content-Type', 'application/json');
    if (deny) { res.writeHead(401); res.end(JSON.stringify({ error: sample.apiKey })); }
    else res.end(JSON.stringify({ data: [{ id: 'model-b' }, { id: 'model-a' }, { id: 'model-b' }] }));
  });
  const { call } = await fixture(t);
  const saved = (await call('/providers/save', { ...sample, baseUrl })).body;
  const listed = await call('/providers/models', { id: saved.activeId });
  assert.equal(listed.status, 200); assert.deepEqual(listed.body.models, ['model-a', 'model-b']);
  assert.equal(authorization, 'Bearer ' + sample.apiKey);
  deny = true;
  const failed = await call('/providers/models', { id: saved.activeId });
  assert.equal(failed.status, 422); assert.match(failed.body.error, /认证失败/);
  assert.ok(!JSON.stringify(failed.body).includes(sample.apiKey)); assert.equal(requests, 2);
});

test('model discovery does not forward keys through redirects', async t => {
  let forwarded = false;
  const target = await remote(t, (req, res) => { forwarded = true; res.end('{}'); });
  const redirect = await remote(t, (req, res) => { res.writeHead(302, { Location: target + '/models' }); res.end(); });
  const { call } = await fixture(t);
  const result = await call('/providers/models', { baseUrl: redirect, apiKey: sample.apiKey });
  assert.equal(result.status, 422); assert.equal(forwarded, false);
});

test('installed Codex reads the selected third-party provider from runtime overrides', async t => {
  try { locateCodex(); } catch { t.skip('Codex Termux is not installed'); return; }
  const { bridge, call } = await fixture(t);
  const saved = await call('/providers/save', sample); assert.equal(saved.status, 200);
  const config = await bridge.rpc.request('config/read', { includeLayers: false });
  assert.equal(config.config.model_provider, bridge.providers.providerId(saved.body.activeId));
  assert.equal(config.config.model, sample.model);
  assert.ok(!JSON.stringify(config).includes(sample.apiKey));
});

test('real Codex sends a Responses request with the selected model and private key to a local mock provider', async t => {
  try { locateCodex(); } catch { t.skip('Codex Termux is not installed'); return; }
  const received = [];
  const baseUrl = await remote(t, async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/responses') { res.writeHead(404); res.end(); return; }
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    received.push({ authorization: req.headers.authorization, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    let sequence = 0;
    const event = (type, data) => res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, sequence_number: ++sequence, ...data }) + '\n\n');
    const response = { id: 'resp_local_test', object: 'response', created_at: Math.floor(Date.now() / 1000), model: sample.model, status: 'in_progress', output: [] };
    const message = { id: 'msg_local_test', type: 'message', role: 'assistant', status: 'in_progress', content: [] };
    const part = { type: 'output_text', text: '', annotations: [] };
    event('response.created', { response });
    event('response.output_item.added', { output_index: 0, item: message });
    event('response.content_part.added', { item_id: message.id, output_index: 0, content_index: 0, part });
    event('response.output_text.delta', { item_id: message.id, output_index: 0, content_index: 0, delta: 'provider-wiring-ok' });
    const finishedPart = { ...part, text: 'provider-wiring-ok' };
    const finishedMessage = { ...message, status: 'completed', content: [finishedPart] };
    event('response.output_text.done', { item_id: message.id, output_index: 0, content_index: 0, text: finishedPart.text });
    event('response.content_part.done', { item_id: message.id, output_index: 0, content_index: 0, part: finishedPart });
    event('response.output_item.done', { output_index: 0, item: finishedMessage });
    event('response.completed', { response: { ...response, status: 'completed', output: [finishedMessage], usage: { input_tokens: 1, output_tokens: 2, total_tokens: 3 } } });
    res.end();
  });
  const { root, bridge, call } = await fixture(t);
  const events = [], emit = bridge.rpc.emit;
  bridge.rpc.emit = event => { events.push(event); emit(event); };
  await call('/providers/save', { ...sample, baseUrl });
  const started = await call('/rpc', { method: 'thread/start', params: { cwd: root, ephemeral: true, sandbox: 'read-only', approvalPolicy: 'never' } });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const turn = await call('/rpc', { method: 'turn/start', params: { threadId: started.body.thread.id, input: [{ type: 'text', text: 'Reply with a short greeting.' }] } });
  assert.equal(turn.status, 200, JSON.stringify(turn.body));
  const deadline = Date.now() + 10000;
  while (!events.some(event => event.method === 'turn/completed') && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
  assert.ok(events.some(event => event.method === 'turn/completed'), 'Local mock turn did not finish');
  const completed = events.find(event => event.method === 'turn/completed');
  assert.equal(completed.params.turn.status, 'completed', JSON.stringify(completed.params.turn.error));
  assert.ok(received.length > 0); assert.equal(received[0].authorization, 'Bearer ' + sample.apiKey);
  assert.equal(received[0].body.model, sample.model);
  assert.ok(events.some(event => event.method === 'item/agentMessage/delta' && event.params.delta.includes('provider-wiring-ok')));
});
