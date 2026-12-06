'use strict';
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const ROOT = path.resolve(__dirname, '../..');
async function main() {
  const source = path.join(ROOT, 'build/embedded');
  const manifest = JSON.parse(await fsp.readFile(path.join(source, 'runtime-manifest.json'), 'utf8'));
  const base = path.join(ROOT, 'build/runtime-check'), prefix = path.join(base, 'usr'), home = path.join(base, 'home');
  await fsp.mkdir(base, { recursive: true });
  await fsp.cp(path.join(source, 'runtime-data'), prefix, { recursive: true });
  await fsp.copyFile(path.join(source,'runtime-manifest.json'),path.join(prefix,'runtime-manifest.json'));
  for (const dir of ['bin', 'lib', 'tmp', 'libexec/git-core']) await fsp.mkdir(path.join(prefix, dir), { recursive: true });
  await fsp.mkdir(home, { recursive: true });
  const link = async (from, to) => { await fsp.unlink(to).catch(e => { if(e.code !== 'ENOENT') throw e; }); await fsp.symlink(from, to); };
  const native = path.join(source, 'lib/arm64-v8a');
  for (const [name, file] of Object.entries(manifest.libraries)) await link(path.join(native, file), path.join(prefix, 'lib', name));
  for (const [name, file] of Object.entries(manifest.executables)) {
    await link(path.join(native, file), path.join(prefix, 'bin', name));
    if (name.startsWith('git-')) await link(path.join(native, file), path.join(prefix, 'libexec/git-core', name));
  }
  for (const name of manifest.coreutils) await link(path.join(prefix,'bin/coreutils'), path.join(prefix,'bin',name));
  for (const [name,target] of Object.entries({sh:'bash',awk:'gawk',python:'python3.14',python3:'python3.14'})) await link(path.join(prefix,'bin',target),path.join(prefix,'bin',name));
  for (const [name,target] of Object.entries({npm:'npm-cli.js',npx:'npx-cli.js'})) await fsp.writeFile(path.join(prefix,'bin',name), '#!' + prefix + '/bin/node\nrequire(\'../lib/node_modules/npm/bin/' + target + '\');\n',{mode:0o700});
  await fsp.writeFile(path.join(home,'.bash_profile'), 'export PATH="$PREFIX/bin:/system/bin"\n');
  await fsp.writeFile(path.join(prefix,'bin/check-shebang'), '#!/usr/bin/env node\nconsole.log("shebang-relocated-ok");\n', {mode:0o700});
  const env = { ANDROID_ROOT:'/system', ANDROID_DATA:'/data', HOME:home, PREFIX:prefix, TMPDIR:path.join(prefix,'tmp'),
    PATH:prefix+'/bin:/system/bin', SHELL:prefix+'/bin/bash', LD_LIBRARY_PATH:prefix+'/lib:'+native,
    LD_PRELOAD:native+'/libcodex_compat.so', LANG:'C.UTF-8', TERM:'xterm-256color', COLORTERM:'truecolor',
    TERMINFO:prefix+'/share/terminfo', TERMINFO_DIRS:prefix+'/share/terminfo', PYTHONHOME:prefix, PYTHONUSERBASE:home+'/.local',
    SSL_CERT_FILE:prefix+'/etc/tls/cert.pem', CURL_CA_BUNDLE:prefix+'/etc/tls/cert.pem', NODE_EXTRA_CA_CERTS:prefix+'/etc/tls/cert.pem',
    OPENSSL_CONF:prefix+'/etc/tls/openssl.cnf', GIT_EXEC_PATH:prefix+'/libexec/git-core', GIT_TEMPLATE_DIR:prefix+'/share/git-core/templates',
    GIT_CONFIG_NOSYSTEM:'1', npm_config_prefix:prefix, npm_config_cache:home+'/.npm',
    CODEX_MOBILE_STANDALONE:'1', CODEX_MOBILE_BINARY:prefix+'/bin/codex', CODEX_MOBILE_CORE_VERSION:manifest.coreVersion,
    CODEX_PACKAGE_TESTS:process.env.CODEX_PACKAGE_TESTS||'' };
  const run = (name,args,options={}) => execFileSync(path.join(prefix,'bin',name),args,{cwd:home,env,encoding:'utf8',timeout:30000,maxBuffer:4*1024*1024,...options});
  for (const [name,args,pattern] of [
    ['node',['--version'],/^v24\./], ['bash',['--version'],/GNU bash/], ['git',['--version'],/git version/],
    ['rg',['--version'],/ripgrep/], ['python3',['-c','import ssl, sqlite3, ctypes, bz2, lzma, dbm.gnu, readline; import pip; print("python-libraries-ok")'],/python-libraries-ok/],
    ['codex',['--version'],/codex-cli/],
    ['bash',['-lc','npm --version; npx --version; check-shebang'],/shebang-relocated-ok/],
    ['node',['-e',"const c=require('child_process');for(const command of ['npm --version','python3 -m pip --version','check-shebang']){process.stdout.write(c.execSync(command,{encoding:'utf8'}));}"],/shebang-relocated-ok/],
    ['bash',['-lc','git init -q local-repo && cd local-repo && git status --short && printf git-worktree-ok'],/git-worktree-ok/]
  ]) { const result=run(name,args); assert.match(result,pattern); console.log('PASS',name,args[0],result.trim().slice(0,160)); }
  const readelf = '/data/data/com.termux/files/usr/bin/readelf';
  const system=new Set(['libc.so','libm.so','libdl.so','liblog.so','libandroid.so','libz.so']);
  for(const name of await fsp.readdir(native)) {
    const dynamic=execFileSync(readelf,['-d',path.join(native,name)],{encoding:'utf8'});
    for(const m of dynamic.matchAll(/\(NEEDED\).*?\[([^\]]+)\]/g)) assert.ok(system.has(m[1]) || manifest.libraries[m[1]], name+' missing '+m[1]);
    assert.ok(!dynamic.includes('/data/data/com.termux/'),name+' has unrelocated loader path');
  }
  console.log('PASS complete native dependency closure');
  if(process.argv.includes('--packages')) {
    Object.assign(process.env,env);
    const packages=require('../../app/src/main/assets/package-runtime.cjs');
    await packages.prepareEnvironment({seedPrefix:prefix,home,nativeDir:native,root:path.join(base,'packages')});
    env.CODEX_PACKAGE_ROOT=process.env.CODEX_PACKAGE_ROOT;
    const target=packages.invocation(packages.USR+'/bin/bash',['-lc',process.env.PACKAGE_CHECK_COMMAND||'command -v pkg apt dpkg; apt --version; git --version; python3 -c \'import ssl, pip; print("package-python-ok")\'; npm --version'],{cwd:home,env,stdio:'inherit'});
    execFileSync(target.command,target.args,{...target.options,timeout:600000});
    console.log('PASS persistent package environment');
  }
  if (!process.argv.includes('--prepare-only')) {
    const tests=(await fsp.readdir(path.join(ROOT,'tests'))).filter(n=>n.endsWith('.test.cjs')).map(n=>path.join(ROOT,'tests',n));
    // Package tests share one real dpkg database; avoid racing install/remove operations.
    const flags=env.CODEX_PACKAGE_ROOT?['--test-concurrency=1']:[];
    run('node',['--test',...flags,...tests],{stdio:'inherit',timeout:env.CODEX_PACKAGE_ROOT?600000:180000});
  }
  console.log('Relocated runtime checks passed. No installed Termux tools were added to PATH or LD_LIBRARY_PATH.');
}
main().catch(error=>{console.error(error.stack);process.exitCode=1;});
