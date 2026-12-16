'use strict';
// Build-time bundler. Inputs are Android/Bionic executables and verified Termux
// packages; the output runs entirely in the app's own storage and native lib dir.
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const ROOT = path.resolve(__dirname, '../..');
const PREFIX = '/data/data/com.termux/files/usr';
const OUT = path.join(ROOT, 'build/embedded');
const PACKAGES = path.join(ROOT, 'build/runtime-packages');
const NATIVE = path.join(OUT, 'lib/arm64-v8a');
const DATA = path.join(OUT, 'runtime-data');
const INDEX = PREFIX + '/var/lib/apt/lists/mirrors.cernet.edu.cn_termux_apt_termux-main_dists_stable_main_binary-aarch64_Packages';
const packagePrefix = PACKAGES + '/root' + PREFIX;
const nativeByContent = new Map();
const executableMap = {}, libraryMap = {}, licenses = [], versions = {};
const system = new Set(['libc.so', 'libm.so', 'libdl.so', 'liblog.so', 'libandroid.so', 'libz.so']);
const mirrors = ['https://mirrors.tuna.tsinghua.edu.cn/termux/apt/termux-main/', 'https://mirrors.cernet.edu.cn/termux/apt/termux-main/', 'https://packages.termux.dev/apt/termux-main/'];
async function repositoryIndex() {
  const cached = path.join(PACKAGES, 'Packages');
  if (fs.existsSync(cached) && Date.now() - fs.statSync(cached).mtimeMs < 3600000) return fsp.readFile(cached, 'utf8');
  for (const base of mirrors) {
    try {
      const compressed = execFileSync(PREFIX + '/bin/curl', ['-fsSL', '--retry', '1', '--max-time', '35', base + 'dists/stable/main/binary-aarch64/Packages.gz'], { maxBuffer: 16 * 1024 * 1024 });
      const text = require('node:zlib').gunzipSync(compressed).toString();
      if (!text.includes('Package: git\n')) throw new Error('Invalid package index');
      await fsp.writeFile(path.join(PACKAGES, 'Packages'), text);
      return text;
    } catch (error) { console.warn('Repository unavailable:', base, error.message.split('\n')[0]); }
  }
  return fsp.readFile(fs.existsSync(path.join(PACKAGES, 'Packages')) ? path.join(PACKAGES, 'Packages') : INDEX, 'utf8');
}

function inspect(filename) {
  const output = execFileSync(PREFIX + '/bin/readelf', ['-d', filename], { encoding: 'utf8' });
  return [...output.matchAll(/\(NEEDED\).*?\[([^\]]+)\]/g)].map(m => m[1]);
}
function relocateElf(data) {
  if (data.readUInt32LE(0) !== 0x464c457f || data[4] !== 2 || data[5] !== 1) throw new Error('Expected a little-endian ELF64 binary');
  const ph = Number(data.readBigUInt64LE(32)), size = data.readUInt16LE(54), count = data.readUInt16LE(56);
  const loads = []; let dynamic;
  for (let i = 0; i < count; i++) {
    const p = ph + i * size, type = data.readUInt32LE(p), entry = { offset: Number(data.readBigUInt64LE(p + 8)), address: Number(data.readBigUInt64LE(p + 16)), size: Number(data.readBigUInt64LE(p + 32)) };
    if (type === 1) loads.push(entry); if (type === 2) dynamic = entry;
  }
  if (!dynamic) return data;
  let strings; const runpaths = [];
  for (let i = dynamic.offset; i < dynamic.offset + dynamic.size; i += 16) {
    const tag = Number(data.readBigInt64LE(i)), value = Number(data.readBigUInt64LE(i + 8));
    if (tag === 5) strings = value; if (tag === 29 || tag === 15) runpaths.push(value); if (tag === 0) break;
  }
  const load = loads.find(e => strings >= e.address && strings < e.address + e.size);
  if (load) for (const runpath of runpaths) {
    const start = load.offset + strings - load.address + runpath, end = data.indexOf(0, start);
    if (end - start >= 7) { data.fill(0, start, end); data.write('$ORIGIN', start); }
  }
  return data;
}
async function native(source, packaged) {
  const dependencies = inspect(source);
  const data = relocateElf(await fsp.readFile(source));
  const digest = crypto.createHash('sha256').update(data).digest('hex');
  const existing = nativeByContent.get(digest);
  if (existing) return { packaged: existing, dependencies };
  const destination = path.join(NATIVE, packaged);
  const temporary = destination + '.tmp-' + process.pid;
  await fsp.writeFile(temporary, data, { mode: 0o700 });
  await fsp.rename(temporary, destination);
  nativeByContent.set(digest, packaged);
  return { packaged, dependencies };
}
async function library(name) {
  if (system.has(name) || libraryMap[name]) return;
  const candidates = [path.join(packagePrefix, 'lib', name), path.join(PREFIX, 'lib', name)];
  const filename = candidates.find(file => fs.existsSync(file));
  if (!filename) throw new Error('Missing Android dependency: ' + name);
  const packaged = 'libdep_' + name.replace(/[^a-zA-Z0-9_]/g, '_') + '.so'; libraryMap[name] = packaged;
  const result = await native(filename, packaged); libraryMap[name] = result.packaged;
  for (const dep of result.dependencies) await library(dep);
}
async function executable(name, source) {
  const packaged = 'libexec_' + name.replace(/[^a-zA-Z0-9_]/g, '_') + '.so';
  executableMap[name] = packaged;
  const result = await native(source, packaged); executableMap[name] = result.packaged;
  for (const dep of result.dependencies) await library(dep);
}
async function packageDownload(name, metadata) {
  if (!metadata) throw new Error('No repository metadata for ' + name);
  const file = path.join(PACKAGES, path.basename(metadata.Filename));
  const valid = () => fs.existsSync(file) && crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') === metadata.SHA256;
  if (!valid()) {
    console.log('Download', name, metadata.Version);
    let downloaded = false;
    for (const base of mirrors) {
      try { execFileSync(PREFIX + '/bin/curl', ['-fsSL', '--retry', '1', '--max-time', '180', '--speed-limit', '2000', '--speed-time', '20', '--output', file, base + metadata.Filename], { stdio: 'inherit' }); if (valid()) { downloaded = true; break; } } catch { /* next mirror */ }
    }
    if (!downloaded) throw new Error('Cannot download verified package ' + name);
  }
  execFileSync(PREFIX + '/bin/dpkg-deb', ['-x', file, path.join(PACKAGES, 'root')]);
  versions[name] = metadata.Version;
}
async function copyData(source, target) { if (fs.existsSync(source)) await fsp.cp(source, path.join(DATA, target), { recursive: true, dereference: true }); }
async function main() {
  await fsp.rm(NATIVE, { recursive: true, force: true });
  await fsp.rm(DATA, { recursive: true, force: true });
  await fsp.mkdir(NATIVE, { recursive: true }); await fsp.mkdir(DATA, { recursive: true }); await fsp.mkdir(PACKAGES, { recursive: true });
  const index = new Map();
  for (const block of (await repositoryIndex()).split('\n\n')) {
    const info = Object.fromEntries(block.split('\n').filter(line => /^[\w-]+:/.test(line)).map(line => { const i = line.indexOf(':'); return [line.slice(0, i), line.slice(i + 1).trim()]; }));
    if (info.Package) index.set(info.Package, info);
  }
  for (const name of ['git', 'ripgrep', 'python', 'gdbm', 'python-pip', 'python-ensurepip-wheels', 'ncurses', 'ncurses-ui-libs', 'libffi', 'libcrypt', 'proot', 'libtalloc', 'libandroid-shmem']) await packageDownload(name, index.get(name));
  execFileSync(PREFIX + '/bin/clang', ['-shared', '-fPIC', '-Oz', '-Wl,-z,max-page-size=16384', '-o', path.join(NATIVE, 'libcodex_compat.so'), path.join(__dirname, 'compat.c'), '-ldl'], { stdio: 'inherit' });
  const compat = path.join(NATIVE, 'libcodex_compat.so');
  await fsp.writeFile(compat, relocateElf(await fsp.readFile(compat)));
  const bin = name => path.join(PREFIX, 'bin', name), external = name => path.join(packagePrefix, 'bin', name);
  const core = process.env.CODEX_CORE_DIR || PREFIX + '/lib/node_modules/@sgwany/codex-cli-termux-zh';
  await executable('codex', process.env.CODEX_CORE_BIN || core + '/bin/codex.bin'); versions.codex = '0.144.4-zh.1';
  for (const name of ['node', 'bash', 'script', 'coreutils', 'grep', 'sed', 'gawk', 'tar', 'unzip', 'curl', 'find', 'xargs', 'gzip', 'bzip2', 'xz', 'patch']) await executable(name, bin(name));
  for (const name of ['git', 'rg', 'python3.14']) await executable(name, external(name));
  await executable('proot',external('proot'));
  for(const name of await fsp.readdir(path.join(packagePrefix,'libexec/proot'))) {
    if(name==='loader32')continue; // This APK intentionally supports AArch64 only.
    await native(path.join(packagePrefix,'libexec/proot',name),'libproot_'+name.replace(/[^a-zA-Z0-9_]/g,'_')+'.so');
  }
  const bootstrap=await require('./package-environment.cjs').prepareBootstrap(path.join(OUT,'package-bootstrap.zip'));
  await copyData(path.join(OUT,'package-bootstrap.zip'),'share/codex/package-bootstrap.zip');
  const gitExec = path.join(packagePrefix, 'libexec/git-core');
  for (const e of await fsp.readdir(gitExec, { withFileTypes: true })) {
    const filename = path.join(gitExec, e.name);
    if (e.isSymbolicLink()) {
      if (await fsp.realpath(filename) === await fsp.realpath(external('git'))) { executableMap[e.name] = executableMap.git; continue; }
    } else if (!e.isFile()) continue;
    const handle = await fsp.open(filename, 'r'); const header = Buffer.alloc(4); await handle.read(header, 0, 4, 0); await handle.close();
    if (header.toString('hex') === '7f454c46') await executable(e.name, filename);
    else await copyData(filename, 'libexec/git-core/' + e.name);
  }
  await copyData(PREFIX + '/lib/node_modules/npm', 'lib/node_modules/npm');
  await copyData(packagePrefix + '/lib/python3.14', 'lib/python3.14');
  const pythonExtensions = path.join(DATA, 'lib/python3.14/lib-dynload');
  for (const name of await fsp.readdir(pythonExtensions)) if (name.endsWith('.so')) {
    const filename = path.join(pythonExtensions, name);
    const dependencies = inspect(filename); await fsp.writeFile(filename, relocateElf(await fsp.readFile(filename)));
    for (const dep of dependencies) await library(dep);
  }
  await copyData(packagePrefix + '/share/git-core/templates', 'share/git-core/templates');
  await copyData(packagePrefix + '/lib/terminfo', 'share/terminfo');
  await copyData(PREFIX + '/share/terminfo', 'share/terminfo');
  await copyData(PREFIX + '/etc/tls/cert.pem', 'etc/tls/cert.pem');
  await copyData(PREFIX + '/etc/tls/openssl.cnf', 'etc/tls/openssl.cnf');
  await fsp.mkdir(path.join(DATA, 'licenses'), { recursive: true });
  for (const prefix of [PREFIX, packagePrefix]) {
    const docs = path.join(prefix, 'share/doc');
    if (!fs.existsSync(docs)) continue;
    for (const entry of await fsp.readdir(docs, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      for (const name of await fsp.readdir(path.join(docs, entry.name))) if (/^(?:COPYING|LICENSE|copyright|NOTICE)/i.test(name)) {
        let source = path.join(docs, entry.name, name);
        if (!fs.existsSync(source) && (await fsp.lstat(source)).isSymbolicLink()) {
          const resolved = path.resolve(path.dirname(source), await fsp.readlink(source));
          if (resolved.startsWith(packagePrefix + '/')) source = PREFIX + resolved.slice(packagePrefix.length);
        }
        if (!fs.existsSync(source) || !(await fsp.stat(source)).isFile()) continue;
        const target = entry.name + '-' + name; await copyData(source, 'licenses/' + target); licenses.push(target);
      }
    }
  }
  await copyData(core + '/LICENSE', 'licenses/Codex-LICENSE'); await copyData(core + '/NOTICE', 'licenses/Codex-NOTICE');
  await copyData(PREFIX + '/share/LICENSES', 'licenses/common');
  const archive = path.join(OUT, 'runtime-data.zip');
  for (const dir of [
    path.join(DATA, 'lib/node_modules/npm/docs'),
    path.join(DATA, 'lib/node_modules/npm/man'),
    path.join(DATA, 'lib/python3.14/pydoc_data')
  ]) await fsp.rm(dir, { recursive: true, force: true });
  const pythonExtensionsToPrune = path.join(DATA, 'lib/python3.14/lib-dynload');
  for (const name of await fsp.readdir(pythonExtensionsToPrune)) {
    if (/^(?:_test|_ctypes_test|_xxtestfuzz).*\.so$/.test(name)) await fsp.rm(path.join(pythonExtensionsToPrune, name), { force: true });
  }
  async function pruneNpmExtras(directory) {
    for (const entry of await fsp.readdir(directory, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const target = path.join(directory, entry.name);
      if (/^(?:docs?|man|tests?|examples?)$/.test(entry.name)) await fsp.rm(target, { recursive: true, force: true });
      else await pruneNpmExtras(target);
    }
  }
  await pruneNpmExtras(path.join(DATA, 'lib/node_modules/npm'));
  const manifest = { version: require(path.join(ROOT,'package.json')).version, abi: 'arm64-v8a', nodeVersion: process.version, coreVersion: versions.codex,
    executables: executableMap, libraries: libraryMap, packages: versions, licenses: [...new Set(licenses)], bootstrap,
    coreutils: ['ls','cat','cp','mv','rm','mkdir','rmdir','touch','stat','chmod','ln','pwd','env','stty','tty','timeout','sleep','date','head','tail','wc','sort','uniq','cut','tr','tee','base64','sha256sum','realpath','readlink','basename','dirname','du','df','echo','printf','yes','true','false','id','whoami','mktemp','install','split','paste','od','seq','test','nproc','sync'] };
  manifest.bootstrap=await require('./update-bootstrap.cjs').prepareUpdatedBootstrap({manifest,data:DATA,nativeDir:NATIVE,build:path.join(ROOT,'build')});
  await fsp.rm(archive, { force: true });
  execFileSync(PREFIX + '/bin/zip', ['-9', '-q', '-r', archive, '.'], { cwd: DATA });
  manifest.dataSha256=crypto.createHash('sha256').update(await fsp.readFile(archive)).digest('hex');
  await fsp.writeFile(path.join(OUT, 'runtime-manifest.json'), JSON.stringify(manifest, null, 2));
  console.log('Embedded runtime prepared:', Object.keys(executableMap).length, 'executables,', Object.keys(libraryMap).length, 'shared libraries');
}
module.exports = { relocateElf };
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
