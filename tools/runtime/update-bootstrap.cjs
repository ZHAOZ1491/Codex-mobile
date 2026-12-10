'use strict';
// Refresh only the bundled base in an isolated build directory, never the developer's prefix.
const fs=require('node:fs');const fsp=fs.promises;const path=require('node:path');const crypto=require('node:crypto');
const {execFile}=require('node:child_process');const {promisify}=require('node:util');const run=promisify(execFile);
const packages=require('../../app/src/main/assets/package-runtime.cjs');
const repository=require('../../app/src/main/assets/repository.cjs');
async function hash(filename){const h=crypto.createHash('sha256');for await(const chunk of fs.createReadStream(filename))h.update(chunk);return h.digest('hex');}
async function prepareUpdatedBootstrap({manifest,data,nativeDir,build}){
 const cache=path.join(build,'runtime-packages'),archive=path.join(cache,'tuna-bootstrap.zip'),metadata=archive+'.json';
 try{
  const saved=JSON.parse(await fsp.readFile(metadata,'utf8'));
   const refreshAge=Date.now()-Date.parse(saved.refreshedAt);
   if(process.env.CODEX_REFRESH_BOOTSTRAP!=='1'&&saved.upstreamSha256===manifest.bootstrap.sha256&&saved.repository===repository.REPOSITORY&&
      (process.env.CODEX_REUSE_BOOTSTRAP==='1'||refreshAge<86400000)&&await hash(archive)===saved.sha256){await fsp.copyFile(archive,path.join(data,'share/codex/package-bootstrap.zip'));return saved;}
 }catch{}
  const work=path.join(build,'bootstrap-update');await fsp.rm(work,{recursive:true,force:true});
  await fsp.rm(path.join(work,'packages.installing'),{recursive:true,force:true});
 const seed=path.join(work,'seed'),home=path.join(work,'home');
 for(const name of ['bin','lib','tmp','share/codex'])await fsp.mkdir(path.join(seed,name),{recursive:true});await fsp.mkdir(home,{recursive:true});
 await fsp.copyFile(path.join(data,'share/codex/package-bootstrap.zip'),path.join(seed,'share/codex/package-bootstrap.zip'));
 await fsp.writeFile(path.join(seed,'runtime-manifest.json'),JSON.stringify(manifest));
 for(const[name,file]of Object.entries(manifest.libraries))await fsp.symlink(path.join(nativeDir,file),path.join(seed,'lib',name));
 for(const[name,file]of Object.entries(manifest.executables))await fsp.symlink(path.join(nativeDir,file),path.join(seed,'bin',name));
 const previous={...process.env};
 try{
  Object.assign(process.env,{HOME:home,PREFIX:seed,PATH:seed+'/bin:/system/bin',TMPDIR:seed+'/tmp',CODEX_NATIVE_DIR:nativeDir,LD_LIBRARY_PATH:seed+'/lib:'+nativeDir,LD_PRELOAD:path.join(nativeDir,'libcodex_compat.so'),DEBIAN_FRONTEND:'noninteractive'});
  const config=await packages.prepareEnvironment({seedPrefix:seed,home,nativeDir,root:path.join(work,'packages'),seedTools:false});
  const invoke=async(command,args)=>{const target=packages.invocation(command,args,{cwd:home});return run(target.command,target.args,{...target.options,timeout:900000,maxBuffer:8*1024*1024});};
  console.log('Refresh bundled base from',repository.REPOSITORY);
  const result=await invoke(packages.USR+'/bin/bash',['--noprofile','--norc','-c','apt-get -o APT::Update::Error-Mode=any update && apt-get -y --with-new-pkgs -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold upgrade && dpkg --audit']);
  process.stdout.write(result.stdout);process.stderr.write(result.stderr);
  const audit=await invoke(packages.USR+'/bin/dpkg',['--audit']);if(audit.stdout.trim())throw new Error('Bundled dpkg audit is not clean: '+audit.stdout);
  const installed=await invoke(packages.USR+'/bin/dpkg-query',['-W','-f=${Package}\t${Version}\n']);
  const packageVersions=Object.fromEntries(installed.stdout.trim().split('\n').map(line=>line.split('\t')));
  const refreshedAt=new Date().toISOString();await repository.writeJson(path.join(config.prefix,'.codex-repository-status.json'),{phase:'ready',lastSuccess:Date.now(),lastAttempt:Date.now(),message:'已内置更新后的清华源索引'});
  for(const name of ['var/cache/apt/archives','var/lib/apt/lists/partial']){await fsp.rm(path.join(config.prefix,name),{recursive:true,force:true});await fsp.mkdir(path.join(config.prefix,name),{recursive:true});}
  const stage=path.join(work,'archive');await fsp.mkdir(stage,{recursive:true});
  const links=[],modes={};
  async function copy(directory,relative=''){
   for(const entry of await fsp.readdir(directory,{withFileTypes:true})){
    const name=relative?relative+'/'+entry.name:entry.name,source=path.join(directory,entry.name),dest=path.join(stage,name);
    if(entry.isSymbolicLink()){links.push((await fsp.readlink(source))+'←'+name);continue;}
    const stat=await fsp.stat(source);modes[name]=stat.mode&0o777;
    if(entry.isDirectory()){await fsp.mkdir(dest,{recursive:true});await copy(source,name);}else if(entry.isFile())await fsp.copyFile(source,dest);
   }
  }
  await copy(config.prefix);
  await fsp.writeFile(path.join(stage,'SYMLINKS.txt'),links.join('\n')+'\n');
  // jar emits portable ZIPs without Unix modes; restore these after extraction.
  await fsp.writeFile(path.join(stage,'.codex-file-modes.json'),JSON.stringify(modes));
  const temporary=archive+'.partial';await run('/data/data/com.termux/files/usr/bin/jar',['--create','--file',temporary,'--no-manifest','-C',stage,'.'],{env:previous,timeout:180000});
  const saved={...manifest.bootstrap,upstreamSha256:manifest.bootstrap.sha256,sha256:await hash(temporary),repository:repository.REPOSITORY,refreshedAt,indexesIncluded:true,packages:packageVersions};
  await fsp.rename(temporary,archive);await repository.writeJson(metadata,saved);await fsp.copyFile(archive,path.join(data,'share/codex/package-bootstrap.zip'));
  console.log('Bundled base updated:',Object.keys(packageVersions).length,'packages; signed repository indexes included');return saved;
 }finally{for(const key of Object.keys(process.env))if(!(key in previous))delete process.env[key];Object.assign(process.env,previous);}
}
module.exports={prepareUpdatedBootstrap};
