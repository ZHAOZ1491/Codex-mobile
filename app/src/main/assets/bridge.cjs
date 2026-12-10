'use strict';

// Local Android bridge. Uses the APK runtime, or an explicit developer prefix.
const http = require('node:http');
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn: nativeSpawn } = require('node:child_process');
const packageRuntime = require('./package-runtime.cjs');
const {TaskProgress}=require('./task-progress.cjs');
const { StringDecoder } = require('node:string_decoder');
const zlib = require('node:zlib');
const { pipeline } = require('node:stream/promises');
const { Transform } = require('node:stream');

const PREFIX = process.env.PREFIX || '/data/data/com.termux/files/usr';
const STANDALONE = process.env.CODEX_MOBILE_STANDALONE === '1';
const quote = s => "'" + String(s).replace(/'/g, "'\\''") + "'";
const digest = data => crypto.createHash('sha256').update(data).digest('hex');
const failure = (message, status = 400) => Object.assign(new Error(message), { status });
const APP_VERSION = '2.4.9';
function spawn(command,args,options={}) {
  const target=packageRuntime.invocation(command,args,options);
  const wrapped=target.command!==command;
  const child=nativeSpawn(target.command,target.args,wrapped?{...target.options,detached:true}:target.options);
  if(wrapped){
    // Terminate the traced command as well as its PRoot supervisor. Sending
    // SIGTERM only to PRoot leaves a live app-server holding its pipes open.
    const kill=child.kill.bind(child);
    child.kill=(signal='SIGTERM')=>{
      if(!child.pid)return false;
      try{process.kill(-child.pid,signal);}catch(error){if(error.code!=='ESRCH')return kill(signal);}
      const timer=setTimeout(()=>{if(child.exitCode===null)kill('SIGKILL');},1500);timer.unref();
      return true;
    };
  }
  return child;
}
function toolPath(name) {
  const managed=packageRuntime.configuration();
  const candidate=managed&&path.join(managed.prefix,'bin',name);
  return candidate&&fs.existsSync(candidate)?candidate:path.join(PREFIX,'bin',name);
}
const MAX_UPLOAD = 512 * 1024 * 1024;
const inside = (root, target) => { const p = path.relative(root, target); return p !== '..' && !p.startsWith('..' + path.sep) && !path.isAbsolute(p); };
const MIME_TYPES = { txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', tsv: 'text/tab-separated-values', json: 'application/json',
  xml: 'application/xml', html: 'text/html', htm: 'text/html', pdf: 'application/pdf', zip: 'application/zip', gz: 'application/gzip',
  tar: 'application/x-tar', '7z': 'application/x-7z-compressed', rar: 'application/vnd.rar',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text', ods: 'application/vnd.oasis.opendocument.spreadsheet', odp: 'application/vnd.oasis.opendocument.presentation',
  epub: 'application/epub+zip', rtf: 'application/rtf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp',
  gif: 'image/gif', svg: 'image/svg+xml', bmp: 'image/bmp', heic: 'image/heic', mp3: 'audio/mpeg', wav: 'audio/wav', mp4: 'video/mp4',
  apk: 'application/vnd.android.package-archive', js: 'text/javascript', py: 'text/x-python', java: 'text/x-java-source', css: 'text/css',
  sql: 'text/plain', yaml: 'text/yaml', yml: 'text/yaml', toml: 'text/plain', log: 'text/plain' };
const fileMime = filename => MIME_TYPES[path.extname(filename).slice(1).toLowerCase()] || 'application/octet-stream';
function safeFilename(value) {
  let name = String(value || 'file').replace(/\\/g, '/').split('/').pop().replace(/[\x00-\x1f\x7f]/g, '_').trim();
  if (!name || name === '.' || name === '..') name = 'file';
  const ext = path.extname(name).slice(0, 20); let base = name.slice(0, name.length - ext.length);
  while (Buffer.byteLength(base + ext) > 180) base = base.slice(0, -1);
  return base + ext;
}
async function atomicJson(filename, value) {
  await fsp.mkdir(path.dirname(filename), { recursive: true, mode: 0o700 });
  const temp = filename + '.tmp-' + crypto.randomBytes(6).toString('hex');
  try { await fsp.writeFile(temp, JSON.stringify(value), { mode: 0o600, flag: 'wx' }); await fsp.rename(temp, filename); }
  finally { await fsp.unlink(temp).catch(() => {}); }
}
const xmlText = text => text.replace(/<[^>]*>/g, '').replace(/&(?:amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);/gi, entity => {
  const named = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'" };
  if (named[entity]) return named[entity];
  const n = entity[2].toLowerCase() === 'x' ? parseInt(entity.slice(3, -1), 16) : parseInt(entity.slice(2, -1), 10);
  return n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
});
async function zipXml(filename, select) {
  const handle = await fsp.open(filename, 'r');
  try {
    const stat = await handle.stat(), length = Math.min(stat.size, 65557);
    const tail = Buffer.alloc(length); await handle.read(tail, 0, length, stat.size - length);
    let end = -1;
    for (let i = length - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50 && i + 22 + tail.readUInt16LE(i + 20) === length) { end = i; break; }
    if (end < 0) throw new Error('不支持此压缩结构');
    const count = tail.readUInt16LE(end + 10), size = tail.readUInt32LE(end + 12), offset = tail.readUInt32LE(end + 16);
    if (count > 10000 || size > 4 * 1024 * 1024 || offset + size > stat.size) throw new Error('文档目录过大或已损坏');
    const table = Buffer.alloc(size); await handle.read(table, 0, size, offset);
    const entries = []; let pos = 0, total = 0;
    for (let i = 0; i < count; i++) {
      if (pos + 46 > size || table.readUInt32LE(pos) !== 0x02014b50) throw new Error('文档目录损坏');
      const nameLength = table.readUInt16LE(pos + 28), extra = table.readUInt16LE(pos + 30), comment = table.readUInt16LE(pos + 32);
      if (pos + 46 + nameLength + extra + comment > size) throw new Error('文档目录损坏');
      const name = table.toString('utf8', pos + 46, pos + 46 + nameLength);
      if (select(name)) {
        const entry = { name, flags: table.readUInt16LE(pos + 8), method: table.readUInt16LE(pos + 10),
          compressed: table.readUInt32LE(pos + 20), size: table.readUInt32LE(pos + 24), offset: table.readUInt32LE(pos + 42) };
        total += entry.size;
        if (entry.flags & 1 || ![0, 8].includes(entry.method) || entry.size > 8 * 1024 * 1024 || entry.compressed > 8 * 1024 * 1024 || total > 16 * 1024 * 1024) throw new Error('文档加密、过大或使用不支持的压缩');
        entries.push(entry);
      }
      pos += 46 + nameLength + extra + comment;
    }
    const documents = [];
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }))) {
      const header = Buffer.alloc(30); await handle.read(header, 0, 30, e.offset);
      if (header.readUInt32LE(0) !== 0x04034b50) throw new Error('文档结构损坏');
      const start = e.offset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
      if (start + e.compressed > stat.size) throw new Error('文档数据损坏');
      const compressed = Buffer.alloc(e.compressed); await handle.read(compressed, 0, e.compressed, start);
      const data = e.method === 0 ? compressed : zlib.inflateRawSync(compressed, { maxOutputLength: 8 * 1024 * 1024 });
      if (data.length !== e.size) throw new Error('文档数据损坏');
      documents.push({ name: e.name, xml: data.toString('utf8') });
    }
    return documents;
  } finally { await handle.close(); }
}
async function extractDocument(filename) {
  const ext = path.extname(filename).slice(1).toLowerCase();
  if (['docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp', 'epub'].includes(ext)) {
    const documents = await zipXml(filename, name => ext === 'docx' ? /^word\/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$/.test(name) :
      ext === 'xlsx' ? /^xl\/(sharedStrings|worksheets\/sheet\d+)\.xml$/.test(name) :
      ext === 'pptx' ? /^ppt\/(slides\/slide\d+|notesSlides\/notesSlide\d+)\.xml$/.test(name) :
      ext === 'epub' ? /\.(xhtml|html|htm)$/i.test(name) : name === 'content.xml');
    let text;
    if (ext === 'xlsx') {
      const shared = documents.find(d => d.name === 'xl/sharedStrings.xml');
      const strings = shared ? [...shared.xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map(m => xmlText(m[1])) : [];
      text = documents.filter(d => d.name !== 'xl/sharedStrings.xml').map(d => d.name + '\n' +
        [...d.xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)].map(row => [...row[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)].map(cell => {
          const value = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(cell[2]);
          const content = value ? xmlText(value[1]) : xmlText(cell[2]);
          return /\bt=["']s["']/.test(cell[1]) ? strings[Number(content)] || '' : content;
        }).join('\t')).join('\n')).join('\n\n');
    } else text = documents.map(d => d.name + '\n' + xmlText(d.xml.replace(/<(?:w:tab|text:tab)\b[^>]*\/?\s*>/g, '\t')
      .replace(/<\/(?:w:p|a:p|text:p|text:h|table:table-row|p|div|h[1-6]|tr)>/gi, '\n').replace(/<(?:br|w:br|text:line-break)\b[^>]*>/gi, '\n'))).join('\n\n');
    return { text: text.slice(0, 600000), note: '已提取文档文字，原文件完整保留。复杂布局、公式和图形请以原文件为准。' };
  }
  if (ext === 'pdf') {
    if (!fs.existsSync(toolPath('pdftotext'))) return { note: 'PDF 原文件已保存；可用 pkg install -y poppler 安装文字提取工具。扫描件需要 OCR。' };
    const text = await new Promise((resolve, reject) => {
      const child = spawn(toolPath('pdftotext'), ['-layout', '-enc', 'UTF-8', filename, '-'],{bindPaths:[path.dirname(filename)]});
      const chunks = []; let bytes = 0, exceeded = false;
      const timer = setTimeout(() => { child.kill(); reject(new Error('PDF 提取超时')); }, 20000);
      child.stdout.on('data', data => { bytes += data.length; if (bytes <= 2 * 1024 * 1024) chunks.push(data); else { exceeded = true; child.kill(); } });
      child.stderr.on('data', () => {}); child.on('error', error => { clearTimeout(timer); reject(error); });
      child.on('close', code => { clearTimeout(timer); code === 0 || exceeded ? resolve(Buffer.concat(chunks).toString('utf8')) : reject(new Error('此 PDF 无法提取文字')); });
    });
    return { text: text.slice(0, 600000), note: text.trim() ? '已提取 PDF 文字；扫描件和图片仍可能需要 OCR。' : '此 PDF 未提取到文字，可能是扫描件，需要 OCR。' };
  }
  return { note: '原文件已保存，Codex 可通过文件工具读取；特殊二进制格式可能需要相应工具。' };
}

function providerUrl(value) {
  let url;
  try { url = new URL(String(value).trim()); } catch { throw failure('请输入完整的 API 地址，例如 https://api.example.com/v1'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw failure('API 地址应为 http/https 基础地址，Key 请单独填写。');
  }
  if (/\/chat\/completions\/?$/i.test(url.pathname)) throw failure('当前 Codex 核心需要 Responses 接口，请填写支持 /responses 的服务基础地址。');
  url.pathname = url.pathname.replace(/\/(responses|models)\/?$/i, '').replace(/\/+$/, '') || '/v1';
  return url.toString().replace(/\/$/, '');
}
function providerText(value, label, limit, optional = false) {
  if (typeof value !== 'string') throw failure(label + '格式无效');
  value = value.trim();
  if ((!optional && !value) || value.length > limit || /[\x00-\x1f\x7f]/.test(value)) throw failure(label + '为空、过长或含有无效字符');
  return value;
}

class ProviderStore {
  constructor(directory) {
    this.directory = directory;
    this.filename = path.join(directory, 'providers.json');
    this.data = { version: 1, revision: 0, activeId: null, providers: [] };
    this.writing = false;
  }
  async load() {
    let text;
    try { text = await fsp.readFile(this.filename, 'utf8'); }
    catch (error) { if (error.code === 'ENOENT') return this; throw failure('读取已保存的模型接口失败', 503); }
    try {
      const data = JSON.parse(text);
      if (data.version !== 1 || !Number.isSafeInteger(data.revision) || !Array.isArray(data.providers) || data.providers.length > 50) throw new Error();
      const ids = new Set();
      for (const p of data.providers) {
        if (!/^[a-f0-9]{32}$/.test(p.id) || ids.has(p.id)) throw new Error();
        ids.add(p.id);
        p.name = providerText(p.name, '接口名称', 80);
        p.baseUrl = providerUrl(p.baseUrl);
        p.model = providerText(p.model, '模型名称', 200);
        p.apiKey = providerText(p.apiKey || '', 'API Key', 16384, true);
        p.models = Array.isArray(p.models) ? p.models.filter(m => typeof m === 'string').slice(0, 500) : [];
      }
      if (data.activeId !== null && !ids.has(data.activeId)) throw new Error();
      this.data = data;
    } catch { throw failure('已保存的模型接口数据损坏，请恢复本机接口数据。', 503); }
    return this;
  }
  list() {
    return { revision: this.data.revision, activeId: this.data.activeId,
      providers: this.data.providers.map(p => ({ id: p.id, name: p.name, baseUrl: p.baseUrl, model: p.model,
        hasKey: Boolean(p.apiKey), models: [...p.models], protocol: 'responses' })) };
  }
  active() { return this.list().providers.find(p => p.id === this.data.activeId) || null; }
  providerId(id) { return 'codex_mobile_' + id; }
  runtime() {
    const args = [], env = {};
    const config = (key, value) => args.push('-c', key + '=' + JSON.stringify(value));
    for (const p of this.data.providers) {
      const prefix = 'model_providers.' + this.providerId(p.id) + '.';
      config(prefix + 'name', p.name); config(prefix + 'base_url', p.baseUrl);
      config(prefix + 'wire_api', 'responses'); config(prefix + 'requires_openai_auth', false);
      if (p.apiKey) {
        const variable = 'CODEX_MOBILE_KEY_' + p.id.toUpperCase();
        config(prefix + 'env_key', variable); env[variable] = p.apiKey;
      }
    }
    const selected = this.active();
    if (selected) { config('model_provider', this.providerId(selected.id)); config('model', selected.model); }
    return { args, env };
  }
  async change(revision, mutate) {
    if (this.writing) throw failure('接口列表正在保存，请稍后重试', 409);
    if (revision !== this.data.revision) throw failure('接口列表已更新，请刷新后重试', 409);
    this.writing = true;
    const next = JSON.parse(JSON.stringify(this.data));
    const temp = this.filename + '.tmp-' + crypto.randomBytes(6).toString('hex');
    try {
      mutate(next); next.revision++;
      await fsp.mkdir(this.directory, { recursive: true, mode: 0o700 });
      await fsp.chmod(this.directory, 0o700);
      await fsp.writeFile(temp, JSON.stringify(next), { mode: 0o600, flag: 'wx' });
      await fsp.rename(temp, this.filename);
      this.data = next;
      return this.list();
    } finally { this.writing = false; await fsp.unlink(temp).catch(() => {}); }
  }
  save(input) {
    const previous = input.id ? this.data.providers.find(p => p.id === input.id) : null;
    if (input.id && !previous) throw failure('接口不存在，请刷新后重试', 404);
    if (!previous && this.data.providers.length >= 50) throw failure('最多保存 50 个接口');
    const p = { id: previous?.id || crypto.randomBytes(16).toString('hex'),
      name: providerText(input.name, '接口名称', 80), baseUrl: providerUrl(input.baseUrl),
      model: providerText(input.model, '模型名称', 200),
      apiKey: input.clearKey ? '' : input.apiKey === undefined || input.apiKey === '' && previous ? previous?.apiKey || '' : providerText(input.apiKey, 'API Key', 16384, true),
      models: Array.isArray(input.models) ? [...new Set(input.models.map(m => providerText(m, '模型名称', 200)))].slice(0, 500) : previous?.models || [] };
    if (!previous && input.apiKey === undefined) p.apiKey = '';
    return this.change(input.revision, next => {
      const index = next.providers.findIndex(value => value.id === p.id);
      if (index < 0) next.providers.push(p); else next.providers[index] = p;
      if (input.activate !== false) next.activeId = p.id;
    });
  }
  activate(input) {
    if (input.id !== null && !this.data.providers.some(p => p.id === input.id)) throw failure('接口不存在', 404);
    return this.change(input.revision, next => { next.activeId = input.id; });
  }
  remove(input) {
    if (!this.data.providers.some(p => p.id === input.id)) throw failure('接口不存在', 404);
    return this.change(input.revision, next => {
      next.providers = next.providers.filter(p => p.id !== input.id);
      if (next.activeId === input.id) next.activeId = null;
    });
  }
  async models(input) {
    const previous = input.id ? this.data.providers.find(p => p.id === input.id) : null;
    if (input.id && !previous) throw failure('接口不存在', 404);
    const baseUrl = providerUrl(input.baseUrl || previous?.baseUrl || '');
    const key = input.clearKey ? '' : input.apiKey ? providerText(input.apiKey, 'API Key', 16384, true) : previous?.apiKey || '';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 16000);
    try {
      const headers = { Accept: 'application/json' };
      if (key) headers.Authorization = 'Bearer ' + key;
      const response = await fetch(baseUrl + '/models', { headers, redirect: 'manual', signal: controller.signal });
      if (!response.ok) {
        await response.body?.cancel();
        throw failure(response.status === 401 || response.status === 403 ? '接口认证失败（HTTP ' + response.status + '），请检查 API Key。' :
          '读取模型列表失败（HTTP ' + response.status + '）。可手动填写模型名称后保存。', 422);
      }
      const chunks = []; let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > 1024 * 1024) { controller.abort(); throw failure('模型列表响应过大', 413); }
        chunks.push(Buffer.from(chunk));
      }
      let value;
      try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
      catch { throw failure('接口未返回标准模型列表，可手动填写模型名称后保存。', 422); }
      const entries = Array.isArray(value.data) ? value.data : Array.isArray(value) ? value : [];
      const models = [...new Set(entries.map(p => typeof p === 'string' ? p : p?.id).filter(m => typeof m === 'string' && m.length <= 200 && !/[\x00-\x1f\x7f]/.test(m)))].sort().slice(0, 500);
      if (!models.length) throw failure('接口没有返回可用模型，可手动填写模型名称后保存。', 422);
      return { models, baseUrl };
    } catch (error) {
      if (error.status) throw error;
      throw failure(controller.signal.aborted ? '读取模型列表超时，请检查地址与网络。' : '无法访问接口，请检查地址、网络与证书。', 502);
    } finally { clearTimeout(timer); }
  }
}

function locateCodex() {
  if (STANDALONE) {
    const binary = process.env.CODEX_MOBILE_BINARY || path.join(PREFIX, 'bin/codex');
    if (!fs.existsSync(binary)) throw failure('内置核心文件不完整，请重新安装完整 APK。', 503);
    return { binary, dir: path.join(PREFIX, 'lib'), version: process.env.CODEX_MOBILE_CORE_VERSION || '0.144.4-zh.1', package: 'embedded-codex' };
  }
  const packages = ['@sgwany/codex-cli-termux-zh', '@mmmbuto/codex-cli-termux'];
  for (const pkg of packages) {
    const dir = path.join(PREFIX, 'lib/node_modules', pkg);
    const binary = path.join(dir, 'bin/codex.bin');
    if (fs.existsSync(binary)) {
      const metadata = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
      return { binary, dir: path.dirname(binary), version: metadata.version, package: pkg };
    }
  }
  throw failure('未找到 Codex Termux。请先在设置中安装核心。', 503);
}

function coreEnvironment(core) {
  const extra = (process.env.LD_LIBRARY_PATH || '').split(':').filter(p => p && p !== PREFIX + '/lib' && p !== PREFIX + '/libexec');
  const env = { ...process.env, PATH: PREFIX + '/bin:' + (process.env.PATH || ''),
    SHELL: PREFIX + '/bin/bash', TERM: 'xterm-256color', COLORTERM: 'truecolor',
    CODEX_MANAGED_BY_NPM: '1', CODEX_SELF_EXE: core.binary,
    LD_LIBRARY_PATH: [core.dir, ...extra].join(':') };
  if(packageRuntime.configuration()) {
    env.PATH=packageRuntime.USR+'/bin:/system/bin';env.SHELL=packageRuntime.USR+'/bin/bash';
    env.LD_LIBRARY_PATH=packageRuntime.USR+'/lib:'+PREFIX+'/lib';
  }
  delete env.CODEX_MOBILE_TOKEN; delete env.CODEX_MOBILE_PORT;
  return env;
}

class CodexRpc {
  constructor(emit, cwd, locate = locateCodex, runtime = () => ({ args: [], env: {} })) {
    this.emit = emit;
    this.cwd = cwd;
    this.locate = locate;
    this.runtime = runtime;
    this.activeTurns = new Set();
    this.startingTurns = 0;
    this.nextId = 1;
    this.pending = new Map();
    this.approvals = new Map();
    this.child = null;
    this.initializing = null;
  }
  async ready() {
    if (this.initializing) return this.initializing;
    this.initializing = this.initialize().catch(error => { this.initializing = null; throw error; });
    return this.initializing;
  }
  async initialize() {
    const core = this.locate();
    const runtime = this.runtime();
    const child = this.child = spawn(core.binary, [...runtime.args, '-c', 'check_for_update_on_startup=false', 'app-server'], {
      cwd: this.cwd, env: { ...coreEnvironment(core), ...runtime.env }, stdio: ['pipe', 'pipe', 'pipe']
    });
    const decoder = new StringDecoder('utf8');
    let buffer = '';
    child.stdout.on('data', data => {
      buffer += decoder.write(data);
      let pos;
      while ((pos = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, pos);
        buffer = buffer.slice(pos + 1);
        try { this.receive(JSON.parse(line)); } catch { /* non-protocol log */ }
      }
    });
    child.stderr.on('data', () => {}); // Protocol errors are returned through JSON-RPC.
    const ended = message => {
      if (this.child !== child) return;
      this.child = null;
      this.initializing = null;
      for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(failure(message, 503)); }
      this.pending.clear();
      this.approvals.clear(); this.activeTurns.clear();
      this.emit({ method: 'bridge/coreExited', params: { message } });
    };
    child.on('error', error => ended('核心启动失败：' + error.message));
    child.on('exit', code => ended('核心已退出（' + code + '），重新连接后可继续历史会话。'));
    const result = await this.send('initialize', {
      clientInfo: { name: 'codex_mobile', title: 'Codex-mobile', version: APP_VERSION },
      capabilities: { experimentalApi: true }
    });
    this.write({ jsonrpc: '2.0', method: 'initialized', params: {} });
    return result;
  }
  write(message) {
    if (!this.child || !this.child.stdin.writable) throw failure('核心未连接', 503);
    this.child.stdin.write(JSON.stringify(message) + '\n');
  }
  send(method, params) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(failure('核心请求超时：' + method, 504)); }, 90000);
      this.pending.set(id, { resolve, reject, timer });
      try { this.write({ jsonrpc: '2.0', id, method, params }); }
      catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
    });
  }
  receive(message) {
    if (message.method) {
      if (message.method === 'turn/started' && message.params?.turn?.id) this.activeTurns.add(message.params.turn.id);
      if (message.method === 'turn/completed' && message.params?.turn?.id) this.activeTurns.delete(message.params.turn.id);
      if (message.id !== undefined) this.approvals.set(String(message.id), message);
      this.emit(message);
    } else if (message.id !== undefined) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pending.delete(message.id);
      if (message.error) pending.reject(failure(message.error.message || JSON.stringify(message.error), 422));
      else pending.resolve(message.result);
    }
  }
  async request(method, params) {
    const starting = method === 'turn/start';
    if (['thread/start','thread/resume','thread/fork'].includes(method) && packageRuntime.instructions()) {
      params={...params,developerInstructions:[params?.developerInstructions,packageRuntime.instructions()].filter(Boolean).join('\n\n')};
    }
    if (starting) this.startingTurns++;
    try { await this.ready(); return await this.send(method, params); }
    finally { if (starting) this.startingTurns--; }
  }
  get busy() { return this.startingTurns > 0 || this.activeTurns.size > 0 || this.approvals.size > 0; }
  respond(id, result) {
    const entry = this.approvals.get(String(id));
    if (!entry) throw failure('此请求已经结束或已经处理', 409);
    this.write({ jsonrpc: '2.0', id: entry.id, result });
    this.approvals.delete(String(id));
  }
  close() {
    const child = this.child;
    this.child = null; this.initializing = null;
    for (const entry of this.pending.values()) { clearTimeout(entry.timer); entry.reject(failure('核心服务正在重启', 503)); }
    this.pending.clear(); this.approvals.clear(); this.activeTurns.clear();
    if (child) child.kill('SIGTERM');
  }
}

class TerminalSessions {
  constructor(runtime = () => ({ args: [], env: {} }), locate = locateCodex, observe = () => {}) { this.sessions = new Map(); this.runtime = runtime; this.locate = locate; this.observe=observe; }
  start({ cwd, cols = 80, rows = 24, args = [], mode = 'codex', command = '' }) {
    if (this.sessions.size >= 8) {
      for (const [id, session] of this.sessions) if (session.exit !== null) this.sessions.delete(id);
      if (this.sessions.size >= 8) throw failure('最多同时运行 8 个终端，请先关闭一个终端。', 409);
    }
    cols = Math.max(20, Math.min(300, Number(cols) || 80));
    rows = Math.max(5, Math.min(150, Number(rows) || 24));
    if (!Array.isArray(args) || args.some(a => typeof a !== 'string')) throw failure('命令参数无效');
    let env = { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor', SHELL: PREFIX + '/bin/bash' };
    delete env.CODEX_MOBILE_TOKEN; delete env.CODEX_MOBILE_PORT;
    let exec;
    const shell=packageRuntime.configuration()?packageRuntime.USR+'/bin/bash':PREFIX+'/bin/bash';
    if (mode === 'shell') exec = command ? shell + ' -lc ' + quote(command) : shell + ' -l';
    else {
      const core = this.locate(), runtime = this.runtime();
      if(packageRuntime.instructions())runtime.args=[...runtime.args,'-c','developer_instructions='+JSON.stringify(packageRuntime.instructions())];
      env = { ...coreEnvironment(core), ...runtime.env };
      exec = [core.binary, ...runtime.args, '-c', 'check_for_update_on_startup=false', ...args].map(quote).join(' ');
    }
    const child = spawn(PREFIX + '/bin/script', ['-q', '-e', '-f', '-c',
      'printf \'\\033]777;codex-app-tty:%s\\007\' "$(' + PREFIX + '/bin/tty)"; ' +
      PREFIX + '/bin/stty cols ' + cols + ' rows ' + rows + '; exec ' + exec, '/dev/null'],
    { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    const id = crypto.randomUUID();
    const session = { id, child, cwd, mode, chunks: [], seq: 0, bytes: 0, exit: null, cols, rows,
      tty: null, ttyAnnounced: false, preamble: '', decoder: new StringDecoder('utf8'), tracked:mode==='shell'?Boolean(command.trim()):args.length>0&&!['resume','fork'].includes(args[0]), stopped:false };
    const append = text => {
      session.chunks.push({ seq: ++session.seq, data: text });
      session.bytes += Buffer.byteLength(text);
      while (session.bytes > 2 * 1024 * 1024 && session.chunks.length > 1) {
        session.bytes -= Buffer.byteLength(session.chunks.shift().data);
      }
    };
    child.stdout.on('data', data => {
      const text = session.decoder.write(data);
      if (session.ttyAnnounced) { append(text); return; }
      // Android restricts /proc even for same-UID processes. Ask the PTY shell for
      // its own tty instead; this also keeps resizing independent of process trees.
      session.preamble += text;
      const marker = /\x1b\]777;codex-app-tty:([^\x07]*)\x07/.exec(session.preamble);
      if (marker) {
        if (/^\/dev\/pts\/\d+$/.test(marker[1])) session.tty = marker[1];
        session.ttyAnnounced = true;
        append(session.preamble.replace(marker[0], '')); session.preamble = '';
      } else if (session.preamble.length > 4096) {
        session.ttyAnnounced = true; append(session.preamble); session.preamble = '';
      }
    });
    child.stderr.on('data', data => append(data.toString()));
    child.on('error', error => { append('\r\n' + error.message); session.exit = -1; });
    child.on('close', code => { append(session.preamble + session.decoder.end()); session.preamble = ''; session.exit = code === null ? -1 : code;if(session.tracked)this.observe({type:'completed',id,code:session.exit,stopped:session.stopped}); });
    child.stdin.on('error', () => {});
    this.sessions.set(id, session);
    if(session.tracked)this.observe({type:'started',id});
    return { id, cols, rows };
  }
  get(id) { const s = this.sessions.get(id); if (!s) throw failure('终端不存在', 404); return s; }
  poll(id, cursor) {
    const s = this.get(id);
    const chunks = s.chunks.filter(c => c.seq > cursor);
    return { id, cursor: s.seq, data: chunks.map(c => c.data).join(''), exit: s.exit,
      truncated: chunks.length > 0 && cursor > 0 && chunks[0].seq > cursor + 1 };
  }
  input(id, data) {
    const s = this.get(id);
    if (s.exit !== null) throw failure('终端已结束', 409);
    if (typeof data !== 'string' || data.length > 65536) throw failure('输入过长');
    s.child.stdin.write(data);
  }
  async resize(id, cols, rows) {
    const s = this.get(id);
    cols = Math.max(20, Math.min(300, Number(cols) || 80));
    rows = Math.max(5, Math.min(150, Number(rows) || 24));
    if (s.tty) {
      await new Promise((resolve, reject) => {
        const stty = spawn(PREFIX + '/bin/stty', ['-F', s.tty, 'cols', String(cols), 'rows', String(rows)]);
        stty.on('error', reject);
        stty.on('exit', code => code === 0 ? resolve() : reject(failure('终端尺寸更新失败')));
      });
      s.cols = cols; s.rows = rows;
      return { cols, rows };
    }
    throw failure('暂时无法调整此终端尺寸', 409);
  }
  stop(id) {
    const s = this.get(id);
    s.stopped=true;
    // End the PTY first, so the foreground job receives SIGHUP as well.
    s.child.stdin.end();
    s.child.kill('SIGTERM');
    this.sessions.delete(id);
  }
  close() { for (const id of this.sessions.keys()) this.stop(id); }
}

class WorkspaceFiles {
  constructor(home, directory, workspace) {
    this.home = home; this.directory = directory; this.workspace = workspace;
    this.roots = []; this.artifacts = []; this.snapshots = new Map(); this.jobs = Promise.resolve(); this.uploading = 0;
  }
  async load() {
    for (const [file, key] of [['access.json', 'roots'], ['artifacts.json', 'artifacts']]) {
      try {
        const data = JSON.parse(await fsp.readFile(path.join(this.directory, file), 'utf8'));
        if (!Array.isArray(data)) throw new Error();
        this[key] = data;
      } catch (error) { if (error.code !== 'ENOENT') throw failure('无法读取目录与文件记录', 503); }
    }
    return this;
  }
  listAccess() { return { workspace: this.workspace(), roots: this.roots, home: this.home, shared: '/storage/emulated/0',
    pdfText: fs.existsSync(toolPath('pdftotext')), maxUpload: MAX_UPLOAD }; }
  async addRoot(input) {
    if (typeof input.path !== 'string' || !path.isAbsolute(input.path)) throw failure('请输入目录的绝对路径');
    let filename;
    try {
      filename = await fsp.realpath(input.path);
      if (!(await fsp.stat(filename)).isDirectory()) throw new Error();
      await fsp.access(filename, fs.constants.R_OK | fs.constants.X_OK | (input.writable ? fs.constants.W_OK : 0));
    } catch { throw failure('无法访问此目录。共享存储请先在设置中授予本 App 文件访问权限；也可使用系统选择器上传文件。', 403); }
    const root = { id: digest(filename).slice(0, 24), path: filename, writable: Boolean(input.writable), name: path.basename(filename) || filename };
    const next = [...this.roots.filter(r => r.id !== root.id), root];
    if (next.length > 50) throw failure('最多添加 50 个目录');
    await atomicJson(path.join(this.directory, 'access.json'), next); this.roots = next;
    return this.listAccess();
  }
  async removeRoot(id) {
    const next = this.roots.filter(r => r.id !== id);
    await atomicJson(path.join(this.directory, 'access.json'), next); this.roots = next; return this.listAccess();
  }
  runtime() {
    const writable = this.roots.filter(r => r.writable).map(r => r.path);
    const packages=packageRuntime.configuration();
    if(packages)writable.push(packages.root,packageRuntime.USR,packageRuntime.LEGACY+'/cache',path.join(this.home,'.cache'),path.join(this.home,'.npm'),path.join(this.home,'.local'));
    return { args: writable.length ? ['-c', 'sandbox_workspace_write.writable_roots=' + JSON.stringify(writable)] : [], env: {} };
  }
  async resolve(input = '.', creating = false, write = false) {
    if (typeof input !== 'string' || input.includes('\0')) throw failure('文件路径无效');
    const candidate = path.resolve(this.workspace(), input);
    let actual;
    try { actual = await fsp.realpath(candidate); }
    catch (error) {
      if (!creating || error.code !== 'ENOENT') throw error;
      actual = path.join(await fsp.realpath(path.dirname(candidate)), path.basename(candidate));
    }
    const roots = [{ path: this.workspace(), writable: true }, ...this.roots];
    const allowed = roots.filter(root => inside(root.path, actual));
    if (!allowed.length) throw failure('文件不在项目或已授权目录内，请先添加目录。', 403);
    if (write && !allowed.some(root => root.writable)) throw failure('此目录仅允许读取，请在目录权限中启用写入。', 403);
    return actual;
  }
  relative(filename) { return inside(this.workspace(), filename) ? path.relative(this.workspace(), filename) : filename; }
  async info(input) {
    const filename = await this.resolve(input), stat = await fsp.stat(filename);
    if (!stat.isFile()) throw failure('请选择文件');
    const mime = fileMime(filename);
    let text = false;
    if (stat.size <= 1024 * 1024 && (mime.startsWith('text/') || ['application/json', 'application/xml', 'image/svg+xml', 'application/octet-stream'].includes(mime))) {
      const handle = await fsp.open(filename, 'r');
      try { const data = Buffer.alloc(Math.min(stat.size, 8192)); await handle.read(data, 0, data.length, 0);
        text = !data.includes(0) && !data.toString('utf8').includes('\ufffd');
      } finally { await handle.close(); }
    }
    return { path: filename, name: path.basename(filename), mime, size: stat.size, modified: stat.mtimeMs,
      text, writable: inside(this.workspace(), filename) || this.roots.some(r => r.writable && inside(r.path, filename)) };
  }
  async browse(input) {
    const directory = await fsp.realpath(input === '~' || !input ? this.home : input);
    let entries;
    try { entries = await fsp.readdir(directory, { withFileTypes: true }); }
    catch { throw failure('无法读取此目录；请检查本 App 的文件访问权限。', 403); }
    const folders = entries.filter(e => e.isDirectory() || e.isSymbolicLink()).slice(0, 1000);
    const dirs = [];
    for (const e of folders) {
      try { if (e.isDirectory() || (await fsp.stat(path.join(directory, e.name))).isDirectory()) dirs.push({ name: e.name, path: path.join(directory, e.name) }); }
      catch { /* unavailable link */ }
    }
    return { path: directory, parent: directory === '/' ? null : path.dirname(directory), directories: dirs.sort((a,b) => a.name.localeCompare(b.name)) };
  }
  async upload(req, name, mime) {
    if (this.uploading >= 3) throw failure('上传任务过多，请稍后重试', 429);
    const declared = Number(req.headers['content-length']);
    if (declared > MAX_UPLOAD) throw failure('单个文件最多 512 MB', 413);
    this.uploading++;
    const dir = path.join(this.workspace(), '.codex-uploads', crypto.randomUUID());
    let committed = false;
    try {
      const parent = path.join(this.workspace(), '.codex-uploads');
      await fsp.mkdir(parent, { recursive: true, mode: 0o700 });
      if (await fsp.realpath(parent) !== parent) throw failure('上传目录不能是符号链接', 403);
      await fsp.mkdir(dir, { mode: 0o700 });
      const filename = path.join(dir, safeFilename(name)), temp = filename + '.part';
      let size = 0; const hash = crypto.createHash('sha256');
      const limit = new Transform({ transform(chunk, encoding, done) {
        size += chunk.length;
        if (size > MAX_UPLOAD) done(failure('单个文件最多 512 MB', 413));
        else { hash.update(chunk); done(null, chunk); }
      } });
      // Keep the HTTP request alive on validation failures so Android receives
      // a useful response. Pipeline owns only the destination stream.
      if (req.aborted || req.destroyed) throw failure('上传已中断', 400);
      req.pipe(limit);
      const aborted = () => limit.destroy(failure('上传已中断', 400));
      req.once('aborted', aborted); req.once('error', aborted);
      try { await pipeline(limit, fs.createWriteStream(temp, { flags: 'wx', mode: 0o600 })); }
      finally { req.removeListener('aborted', aborted); req.removeListener('error', aborted); req.unpipe(limit); }
      if (Number.isFinite(declared) && req.headers['content-length'] && size !== declared) throw failure('文件传输不完整，请重试');
      await fsp.rename(temp, filename);
      let extracted;
      try { extracted = await extractDocument(filename); } catch (error) { extracted = { note: '原文件已保存；文字提取未完成：' + error.message }; }
      let previewPath = null;
      if (extracted.text?.trim()) { previewPath = path.join(dir, 'extracted-text.txt'); if (previewPath === filename) previewPath = path.join(dir, 'document-extracted-text.txt');
        await fsp.writeFile(previewPath, extracted.text, { mode: 0o600, flag: 'wx' }); }
      if (extracted.text?.length >= 600000) extracted.note += ' 文字预览最多保留 60 万字符；需要更多内容时可继续读取原文件。';
      const detected = fileMime(filename);
      const image = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(detected) && size > 0 && size <= 16 * 1024 * 1024;
      committed = true;
      return { path: filename, name: path.basename(filename), mime: detected === 'application/octet-stream' ? String(mime || detected).slice(0, 150) : detected,
        size, hash: hash.digest('hex'), kind: image ? 'image' : 'file', previewPath, note: extracted.note };
    } finally {
      if (!committed) await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
      this.uploading--;
    }
  }
  async scan() {
    const result = new Map(), stack = [[this.workspace(), 0]], start = Date.now();
    const skip = new Set(['.git', 'node_modules', '.gradle', '.cache', '.codex', '.local', '.codex-uploads']);
    while (stack.length && result.size < 7000 && Date.now() - start < 2500) {
      const [directory, depth] = stack.pop();
      let entries; try { entries = await fsp.readdir(directory, { withFileTypes: true }); } catch { continue; }
      for (const entry of entries) {
        if (skip.has(entry.name) || entry.isSymbolicLink()) continue;
        const filename = path.join(directory, entry.name);
        if (entry.isDirectory() && depth < 12) stack.push([filename, depth + 1]);
        else if (entry.isFile()) {
          try { const stat = await fsp.stat(filename); result.set(filename, { size: stat.size, modified: stat.mtimeMs }); } catch { /* removed */ }
          if (result.size >= 7000 || Date.now() - start >= 2500) break;
        }
      }
    }
    return result;
  }
  async record(paths) {
    const workspace = this.workspace(), added = [];
    for (const input of paths.slice(0, 200)) {
      try { const info = await this.info(input); added.push({ ...info, workspace, recorded: Date.now() }); } catch { /* removed or outside roots */ }
    }
    if (added.length) {
      const replaced = new Set(added.map(i => i.path));
      const next = [...added, ...this.artifacts.filter(i => !replaced.has(i.path))].slice(0, 300);
      await atomicJson(path.join(this.directory, 'artifacts.json'), next); this.artifacts = next;
    }
    return added.length;
  }
  track(message, emit) {
    const p = message.params || {};
    if (message.method === 'item/completed' && p.item?.type === 'fileChange') {
      this.jobs = this.jobs.then(() => this.record((p.item.changes || []).map(c => c.path))).then(count => { if (count) emit(); }).catch(() => {});
    }
    if (message.method === 'turn/completed') {
      const previous = this.snapshots.get(p.threadId); this.snapshots.delete(p.threadId);
      if (!previous || previous.workspace !== this.workspace()) return;
      this.jobs = this.jobs.then(async () => {
        if (previous.workspace !== this.workspace()) return;
        const current = await this.scan();
        if (previous.workspace !== this.workspace()) return;
        const changed = [...current].filter(([file, info]) => !previous.files.has(file) || previous.files.get(file).modified !== info.modified || previous.files.get(file).size !== info.size).map(([file]) => file);
        if (await this.record(changed)) emit();
      }).catch(() => {});
    }
  }
}

async function createBridge(options = {}) {
  const token = options.token || crypto.randomBytes(32).toString('hex');
  if (!/^[a-f0-9]{64}$/.test(token)) throw failure('连接密钥格式无效');
  const home = options.home || os.homedir();
  let workspace = await fsp.realpath(options.workspace || home);
  const stateDir = options.stateDir || path.join(home, '.local/share/codex-termux-app');
  const providers = await new ProviderStore(stateDir).load();
  const files = await new WorkspaceFiles(home, stateDir, () => workspace).load();
  const runtime = () => { const p = providers.runtime(), f = files.runtime(); return { args: [...p.args, ...f.args], env: p.env }; };
  const progress=new TaskProgress();
  const terminals = new TerminalSessions(runtime, options.locateCodex || locateCodex,event=>progress.terminal(event));
  const events = [];
  let sequence = 0;
  let eventBytes = 0;
  const waiters = new Set();
  const emit = message => {
    progress.receive(message);
    const event = { seq: ++sequence, ...message };
    events.push(event);
    eventBytes += Buffer.byteLength(JSON.stringify(event));
    while ((events.length > 4000 || eventBytes > 8 * 1024 * 1024) && events.length > 1) {
      eventBytes -= Buffer.byteLength(JSON.stringify(events.shift()));
    }
    for (const wake of [...waiters]) wake();
    files.track(message, () => emit({ method: 'bridge/artifactsUpdated', params: {} }));
  };
  const rpc = new CodexRpc(emit, workspace, options.locateCodex || locateCodex, runtime);
  let changingProvider = false;
  const providerChange = async (action, options = {}) => {
    if (changingProvider) throw failure('模型接口正在保存，请稍后重试。', 409);
    if (options.inactiveSave && options.input?.activate === false && options.input.id !== providers.data.activeId) return action();
    if (rpc.busy) throw failure('任务正在执行；可以先保存未启用的接口，切换或修改当前接口请等任务完成。', 409);
    changingProvider = true;
    try {
      const result = await action(); rpc.close();
      emit({ method: 'bridge/providerChanged', params: { activeProvider: providers.active(), revision: result.revision } });
      return result;
    } finally { changingProvider = false; }
  };
  const scopedPath = (...args) => files.resolve(...args);
  const json = (res, status, value) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(JSON.stringify(value));
  };
  const readBody = async req => {
    let size = 0; const buffers = [];
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 24 * 1024 * 1024) throw failure('请求过大', 413);
      buffers.push(chunk);
    }
    if (!buffers.length) return {};
    try {
      const result = JSON.parse(Buffer.concat(buffers).toString('utf8'));
      if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error();
      return result;
    }
    catch { throw failure('请求 JSON 无效'); }
  };
  const server = http.createServer(async (req, res) => {
    try {
      // Only the native app knows this token. Browser requests and DNS rebinding are rejected.
      const supplied = req.headers.authorization || '';
      const expected = 'Bearer ' + token;
      if (Buffer.byteLength(supplied) !== Buffer.byteLength(expected) || !crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))) {
        return json(res, 401, { error: '连接密钥无效' });
      }
      if (req.headers.origin) return json(res, 403, { error: '仅接受 App 本地连接' });
      const url = new URL(req.url, 'http://127.0.0.1');
      const route = req.method + ' ' + url.pathname;
      if (route === 'POST /upload') {
        const result = await files.upload(req, url.searchParams.get('name'), url.searchParams.get('mime'));
        if (!res.destroyed) json(res, 200, result); return;
      }
      if (route === 'GET /download') {
        const filename = await scopedPath(url.searchParams.get('path'));
        const handle = await fsp.open(filename, 'r');
        try {
          const stat = await handle.stat(); if (!stat.isFile()) throw failure('请选择文件');
          res.writeHead(200, { 'Content-Type': fileMime(filename), 'Content-Length': stat.size, 'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff', 'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(path.basename(filename)) });
          await pipeline(handle.createReadStream({ autoClose: false }), res);
        } finally { await handle.close(); }
        return;
      }
      const body = req.method === 'POST' ? await readBody(req) : {};
      let result;
      switch (route) {
        case 'GET /activity': result=progress.snapshot();break;
        case 'GET /status': {
          let core = null;
          try { const found = (options.locateCodex || locateCodex)(); core = { version: found.version, package: found.package }; } catch { /* installation screen */ }
          result = { app: 'codex-termux-app', version: APP_VERSION, standalone: STANDALONE, core, workspace, home, packages:packageRuntime.information(),
            activeProvider: providers.active(), providerRevision: providers.data.revision, providerManagement: true,
            fileTransfer: true, maxUpload: MAX_UPLOAD, accessRoots: files.roots,
            pid: process.pid, eventCursor: sequence, platform: process.platform, arch: process.arch,
            gitInstalled: fs.existsSync(toolPath('git')), approvals: [...rpc.approvals.values()],
            terminals: [...terminals.sessions.values()].map(s => ({ id: s.id, cwd: s.cwd, mode: s.mode, exit: s.exit })) };
          break;
        }
        case 'GET /events': {
          const after = Number(url.searchParams.get('after')) || 0;
          if (sequence <= after) await new Promise(resolve => {
            const wake = () => { clearTimeout(timer); waiters.delete(wake); resolve(); };
            const timer = setTimeout(wake, 20000);
            waiters.add(wake);
            res.once('close', wake);
          });
          result = { cursor: sequence, events: events.filter(e => e.seq > after),
            lost: events.length > 0 && after > 0 && events[0].seq > after + 1 };
          break;
        }
        case 'POST /rpc': {
          if (changingProvider) throw failure('模型接口正在切换，请稍后重试', 409);
          if (typeof body.method !== 'string' || body.method.length > 200 || ['initialize', 'initialized'].includes(body.method)) throw failure('RPC 方法无效');
          const selected = providers.active();
          const params = { ...(body.params || {}) };
          if (selected) {
            if (['thread/start', 'thread/resume', 'thread/fork'].includes(body.method)) params.modelProvider = providers.providerId(selected.id);
            if (['thread/start', 'thread/resume', 'thread/fork', 'turn/start'].includes(body.method) && !params.model) params.model = selected.model;
          }
          if (body.method === 'turn/start') {
            files.snapshots.set(params.threadId, { workspace, files: await files.scan() });
            if (files.roots.length && Array.isArray(params.input)) params.input = [...params.input, { type: 'text', text:
              '本次任务可使用以下用户添加的本地目录。读取其中的文件需要使用文件工具。\n' + files.roots.map(root => JSON.stringify({ path: root.path, access: root.writable ? 'read-write' : 'read-only' })).join('\n') }];
          }
          if(body.method==='turn/interrupt')progress.interrupt(params.threadId,params.turnId);
          result = await rpc.request(body.method, params); break;
        }
        case 'GET /providers': result = providers.list(); break;
        case 'POST /providers/save': result = await providerChange(() => providers.save(body), { inactiveSave: true, input: body }); break;
        case 'POST /providers/activate': result = await providerChange(() => providers.activate(body)); break;
        case 'POST /providers/delete': result = await providerChange(() => providers.remove(body)); break;
        case 'POST /providers/models': result = await providers.models(body); break;
        case 'POST /rpc/respond': progress.respond(body.id,body.result);rpc.respond(body.id, body.result); result = { ok: true }; break;
        case 'GET /access': result = files.listAccess(); break;
        case 'GET /directories': result = await files.browse(url.searchParams.get('path')); break;
        case 'POST /access/add':
        case 'POST /access/remove': {
          if (rpc.busy || changingProvider) throw failure('请先停止当前任务，再修改目录权限。', 409);
          changingProvider = true;
          try {
            result = route.endsWith('/add') ? await files.addRoot(body) : await files.removeRoot(body.id);
            rpc.close(); emit({ method: 'bridge/accessChanged', params: {} });
          } finally { changingProvider = false; }
          break;
        }
        case 'GET /file/info': result = await files.info(url.searchParams.get('path')); break;
        case 'GET /artifacts': result = { files: files.artifacts.filter(a => a.workspace === workspace) }; break;
        case 'POST /workspace': {
          if (files.uploading) throw failure('请等待文件上传完成后再切换项目。', 409);
          const next = await fsp.realpath(body.path === '~' ? home : body.path);
          if (!(await fsp.stat(next)).isDirectory()) throw failure('请选择文件夹');
          workspace = next;
          rpc.cwd = next;
          result = { workspace }; break;
        }
        case 'GET /files': {
          const directory = await scopedPath(url.searchParams.get('path') || '.');
          const list = await fsp.readdir(directory, { withFileTypes: true });
          const roots = [workspace, ...files.roots.map(r => r.path)].filter(root => inside(root, directory)).sort((a,b) => b.length - a.length);
          result = { path: files.relative(directory), absolutePath: directory, workspace,
            parent: directory === roots[0] ? null : files.relative(path.dirname(directory)), entries: list.slice(0, 1500).map(e => ({ name: e.name,
            directory: e.isDirectory(), symlink: e.isSymbolicLink(), path: files.relative(path.join(directory, e.name)) }))
            .sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name)) }; break;
        }
        case 'GET /file': {
          const filename = await scopedPath(url.searchParams.get('path'));
          const stat = await fsp.stat(filename);
          if (!stat.isFile() || stat.size > 1024 * 1024) throw failure('编辑器支持 1 MB 以内的文本文件', 413);
          const data = await fsp.readFile(filename);
          if (data.includes(0)) throw failure('此文件为二进制文件，请使用终端处理');
          result = { path: files.relative(filename), text: data.toString('utf8'), hash: digest(data) }; break;
        }
        case 'POST /file': {
          const filename = await scopedPath(body.path, true, true);
          if (typeof body.text !== 'string' || Buffer.byteLength(body.text) > 1024 * 1024) throw failure('文件内容过大', 413);
          let current = null;
          try { current = await fsp.readFile(filename); } catch (error) { if (error.code !== 'ENOENT') throw error; }
          if ((current === null && body.hash !== null) || (current !== null && digest(current) !== body.hash)) {
            throw failure('文件已被其他操作修改，请重新打开后再保存。', 409);
          }
          const temporary = filename + '.codex-app-' + crypto.randomBytes(6).toString('hex');
          try {
            const mode = current === null ? 0o600 : (await fsp.stat(filename)).mode & 0o777;
            await fsp.writeFile(temporary, body.text, { mode, flag: 'wx' });
            await fsp.chmod(temporary, mode);
            await fsp.rename(temporary, filename);
          } finally { await fsp.unlink(temporary).catch(() => {}); }
          result = { hash: digest(Buffer.from(body.text)) }; break;
        }
        case 'POST /attachment': {
          if (typeof body.data !== 'string' || !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(body.mime)) throw failure('不支持的图片类型');
          const data = Buffer.from(body.data, 'base64');
          if (!data.length || data.length > 16 * 1024 * 1024) throw failure('图片必须小于 16 MB', 413);
          const dir = path.join(stateDir, 'attachments');
          await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
          const filename = path.join(dir, crypto.randomUUID() + '.' + body.mime.split('/')[1]);
          await fsp.writeFile(filename, data, { mode: 0o600, flag: 'wx' });
          result = { path: filename, name: String(body.name || '图片').slice(0, 150) }; break;
        }
        case 'GET /config': {
          const filename = path.join(home, '.codex/config.toml');
          const data = await fsp.readFile(filename).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
          result = { text: data === null ? '' : data.toString('utf8'), hash: data === null ? null : digest(data) }; break;
        }
        case 'POST /config': {
          if (typeof body.text !== 'string' || body.text.length > 1024 * 1024) throw failure('配置过大');
          const dir = path.join(home, '.codex');
          const filename = path.join(dir, 'config.toml');
          await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
          const previous = await fsp.readFile(filename).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
          if ((previous === null ? null : digest(previous)) !== body.hash) throw failure('配置已变化，请重新加载。', 409);
          if (previous) await fsp.writeFile(filename + '.app-backup-' + Date.now(), previous, { mode: 0o600 });
          const temp = filename + '.tmp-' + crypto.randomBytes(6).toString('hex');
          try { await fsp.writeFile(temp, body.text, { mode: 0o600, flag: 'wx' }); await fsp.rename(temp, filename); }
          finally { await fsp.unlink(temp).catch(() => {}); }
          rpc.close();
          result = { hash: digest(Buffer.from(body.text)), restart: true }; break;
        }
        case 'POST /terminal/start':
          if (changingProvider) throw failure('模型接口正在切换，请稍后重试', 409);
          result = terminals.start({ ...body, cwd: workspace }); break;
        case 'GET /terminal/poll': result = terminals.poll(url.searchParams.get('id'), Number(url.searchParams.get('after')) || 0); break;
        case 'POST /terminal/input': if(typeof body.data==='string'&&/[\x03\x1c]/.test(body.data))progress.manualStop('terminal:'+body.id);terminals.input(body.id, body.data); result = { ok: true }; break;
        case 'POST /terminal/resize': result = await terminals.resize(body.id, body.cols, body.rows); break;
        case 'POST /terminal/stop': progress.manualStop('terminal:'+body.id);terminals.stop(body.id); result = { ok: true }; break;
        default: throw failure('接口不存在', 404);
      }
      if (!res.destroyed) json(res, 200, result === undefined ? null : result);
    } catch (error) {
      if (!res.headersSent && !res.destroyed) json(res, error.status || 500, { error: error.message || String(error) });
    }
  });
  server.requestTimeout = 600000;
  server.headersTimeout = 10000;
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(options.port || 0, '127.0.0.1', resolve); });
  return { server, token, port: server.address().port, rpc, terminals, providers, files, progress, emit,
    async close() { for (const wake of waiters) wake(); rpc.close(); terminals.close(); await files.jobs; server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } };
}

module.exports = { createBridge, CodexRpc, TerminalSessions, ProviderStore, WorkspaceFiles, extractDocument, fileMime, safeFilename, providerUrl, locateCodex, coreEnvironment, quote };
if (require.main === module || process.env.CODEX_MOBILE_INLINE === '1') {
  createBridge(globalThis.CODEX_MOBILE_OPTIONS || {}).then(bridge => {
    console.log('Codex-mobile 本地服务已启动：127.0.0.1:' + bridge.port);
    let stopping = false;
    const stop = () => { if (!stopping) { stopping = true; bridge.close().finally(() => process.exit(0)); } };
    process.on('SIGTERM', stop); process.on('SIGINT', stop);
  }).catch(error => { console.error('本地服务启动失败：' + error.message); process.exitCode = 1; });
}
