'use strict';
const{test}=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs/promises');const path=require('node:path');const os=require('node:os');
const{execFileSync}=require('node:child_process');
const packages=require('../app/src/main/assets/package-runtime.cjs');
const enabled=Boolean(process.env.CODEX_PACKAGE_ROOT)&&process.env.CODEX_PACKAGE_TESTS==='1';
function run(command,cwd=process.env.HOME){const target=packages.invocation(packages.USR+'/bin/bash',['-lc',command],{cwd,encoding:'utf8'});return execFileSync(target.command,target.args,{...target.options,timeout:90000,maxBuffer:4*1024*1024});}
test('private package prefix has real APT/dpkg and a verified repository index',{skip:!enabled},async()=>{
 const config=packages.configuration();
 assert.notEqual(config.prefix,packages.USR);assert.match(run('apt --version; dpkg --print-architecture; pkg show clang'),/aarch64/);
 const index=await fs.readdir(path.join(config.prefix,'var/lib/apt/lists'));assert.ok(index.some(name=>name.endsWith('_InRelease')));
 assert.match(packages.instructions(),/pkg install -y/);
});
test('a fresh package environment initializes from the bundled bootstrap without an installed prefix',{skip:!enabled,timeout:180000},async t=>{
 const previous=process.env.CODEX_PACKAGE_ROOT,config=packages.configuration();
 const temporary=await fs.mkdtemp(path.join(os.tmpdir(),'codex-bootstrap-'));
 t.after(async()=>{process.env.CODEX_PACKAGE_ROOT=previous;await fs.rm(temporary,{recursive:true,force:true});});
 const fresh=await packages.prepareEnvironment({seedPrefix:config.seedPrefix,home:config.home,nativeDir:config.nativeDir,root:path.join(temporary,'packages')});
 assert.notEqual(fresh.prefix,config.prefix);
 assert.ok(await fs.stat(path.join(fresh.root,'.configured')));
 assert.match(await fs.readFile(path.join(fresh.prefix,'etc/apt/sources.list'),'utf8'),/mirrors\.tuna\.tsinghua\.edu\.cn/);
 const lists=await fs.readdir(path.join(fresh.prefix,'var/lib/apt/lists'));assert.ok(lists.some(name=>name.includes('tuna')&&name.endsWith('_InRelease')));
 const repository=packages.information().repository;assert.equal(repository.phase,'ready');assert.equal(repository.mirror,'清华 TUNA');
 const output=run('apt --version && dpkg --print-architecture && git --version && node --version && python3 -c \'import ssl, pip; print("fresh-python-ok")\' && npm --version');
 assert.match(output,/apt 2\./);assert.match(output,/aarch64/);assert.match(output,/git version/);assert.match(output,/fresh-python-ok/);
});
test('automatic repository refresh verifies the TUNA index and throttles repeated refreshes',{skip:!enabled,timeout:120000},async()=>{
 const updated=await packages.refreshRepository({force:true});assert.equal(updated.phase,'ready');assert.equal(updated.mirror,'清华 TUNA');assert.ok(updated.lastSuccess>0);
 const cached=await packages.refreshRepository();assert.equal(cached.lastAttempt,updated.lastAttempt);
});
test('APT installs, upgrades and removes a local package with maintainer scripts and persists it across restart',{skip:!enabled,timeout:90000},async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'codex-dpkg-')),config=packages.configuration();
  t.after(async()=>{try{run('if dpkg-query -W codex-runtime-check >/dev/null 2>&1; then apt-get remove -y codex-runtime-check; fi',root);}finally{await fs.rm(root,{recursive:true,force:true});}});
 for(const version of ['1.0','2.0']){
  const source=path.join(root,'source-'+version),deb=path.join(root,'check-'+version+'.deb');
   await fs.mkdir(path.join(source,'DEBIAN'),{recursive:true});
  const bin=path.join(source,packages.USR,'bin');await fs.mkdir(bin,{recursive:true});
  await fs.writeFile(path.join(source,'DEBIAN/control'),'Package: codex-runtime-check\nVersion: '+version+'\nArchitecture: aarch64\nMaintainer: Runtime Test <test@example.invalid>\nDescription: local install and upgrade check\nDepends: bash\n');
  await fs.writeFile(path.join(bin,'codex-package-check'),'#!'+packages.USR+'/bin/sh\nprintf codex-package-'+version+'\n',{mode:0o755});
  await fs.writeFile(path.join(source,'DEBIAN/postinst'),'#!'+packages.USR+'/bin/sh\nprintf configured-'+version+' > "$PREFIX/share/codex-package-check"\n',{mode:0o755});
   // Android's private umask is 077; package directories and scripts need standard Debian modes.
   assert.match(run('chmod -R u=rwX,go=rX '+packages.quote(source)+' && dpkg-deb --build '+packages.quote(source)+' '+packages.quote(deb)+' && apt-get install -y '+packages.quote(deb)+' && codex-package-check',root),new RegExp('codex-package-'+version));
  assert.equal(await fs.readFile(path.join(config.prefix,'share/codex-package-check'),'utf8'),'configured-'+version);
 }
 await packages.prepareEnvironment({seedPrefix:config.seedPrefix,home:config.home,nativeDir:config.nativeDir,root:config.root});
 assert.match(run('codex-package-check'),/codex-package-2.0/);
 assert.match(run('dpkg-query -W -f=\'${Version}\' codex-runtime-check'),/2\.0/);
 run('apt-get remove -y codex-runtime-check',root);
 await packages.prepareEnvironment({seedPrefix:config.seedPrefix,home:config.home,nativeDir:config.nativeDir,root:config.root});
 assert.equal(run('if command -v codex-package-check; then exit 1; else printf removed-ok; fi'), 'removed-ok');
});
test('downloaded clang compiles and runs C/C++ and works from Node and Python subprocesses',{skip:!enabled,timeout:90000},async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'codex-clang-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 await fs.writeFile(path.join(root,'hello.c'),'#include <stdio.h>\nint main(void){puts("c-toolchain-ok");return 0;}\n');
 await fs.writeFile(path.join(root,'hello.cpp'),'#include <iostream>\nint main(){std::cout << "cpp-toolchain-ok" << std::endl;}\n');
 const output=run('clang hello.c -o hello-c && ./hello-c && clang++ hello.cpp -o hello-cpp && ./hello-cpp && node -e \'const c=require("child_process");process.stdout.write(c.execFileSync("clang",["--version"]));\' && python3 -c \'import subprocess; print(subprocess.check_output(["./hello-c"], text=True))\'',root);
 assert.match(output,/c-toolchain-ok/);assert.match(output,/cpp-toolchain-ok/);assert.match(output,/clang version/);
});
