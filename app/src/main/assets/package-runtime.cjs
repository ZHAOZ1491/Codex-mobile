'use strict';
// Real Termux APT/dpkg in a persistent, app-owned prefix. PRoot translates the
// upstream absolute paths for every descendant, including newly installed ELF.
const fs=require('node:fs');
const fsp=fs.promises;
const path=require('node:path');
const crypto=require('node:crypto');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const run=promisify(execFile);
const repository=require('./repository.cjs');
const LEGACY='/data/data/com.termux';
const USR=LEGACY+'/files/usr';
const SYSTEM_DIRS=['/dev','/proc','/sys','/system','/apex','/vendor','/odm','/product','/system_ext','/storage','/mnt'];
const quote=s=>"'"+String(s).replace(/'/g,"'\\''")+"'";
async function symlink(target,dest){
  await fsp.mkdir(path.dirname(dest),{recursive:true});
  let existing;try{existing=await fsp.lstat(dest);}catch(e){if(e.code!=='ENOENT')throw e;}
  if(existing&&!existing.isSymbolicLink())return;
  if(existing)await fsp.unlink(dest);
  await fsp.symlink(target,dest);
}
async function seedFallback(prefix,seed,alias){
  // APT's files always win. Only add tools/data absent from the bootstrap;
  // subsequent dpkg installations can replace these ordinary files/symlinks.
  const catalogFile=path.join(prefix,'.codex-fallback.json');
  const catalog=fs.existsSync(catalogFile)?JSON.parse(await fsp.readFile(catalogFile,'utf8')):{files:[],directories:[]};
  for(const directory of ['bin','lib','libexec/git-core']){
    const source=path.join(seed,directory),dest=path.join(prefix,directory);
    if(!fs.existsSync(source))continue;
    await fsp.mkdir(dest,{recursive:true});
    for(const name of await fsp.readdir(source)){
      const from=path.join(source,name),to=path.join(dest,name),stat=await fsp.lstat(from);
      if(stat.isDirectory())continue;
      const key=directory+'/'+name;
      if(!fs.existsSync(to)&&!catalog.files.includes(key)){
        await symlink(path.join(alias,directory,name),to);catalog.files.push(key);
      }
    }
  }
  for(const directory of ['lib/node_modules','share/git-core','share/terminfo']){
    const source=path.join(seed,directory),dest=path.join(prefix,directory);
    if(fs.existsSync(source)&&!fs.existsSync(dest)&&!catalog.directories.includes(directory)){
      const temporary=dest+'.codex-seeding';await fsp.rm(temporary,{recursive:true,force:true});
      await fsp.cp(source,temporary,{recursive:true,dereference:true});await fsp.rename(temporary,dest);catalog.directories.push(directory);
    }
  }
  for(const name of await fsp.readdir(path.join(seed,'lib'))){
    if(!/^python\d+\.\d+$/.test(name))continue;
    const dest=path.join(prefix,'lib',name);
    const directory='lib/'+name;
    if(!fs.existsSync(dest)&&!catalog.directories.includes(directory)){
      const temporary=dest+'.codex-seeding';await fsp.rm(temporary,{recursive:true,force:true});
      await fsp.cp(path.join(seed,'lib',name),temporary,{recursive:true,dereference:true});await fsp.rename(temporary,dest);catalog.directories.push(directory);
    }
  }
  await fsp.writeFile(catalogFile+'.partial',JSON.stringify(catalog));await fsp.rename(catalogFile+'.partial',catalogFile);
}
async function prepareEnvironment({seedPrefix=process.env.PREFIX,home=process.env.HOME,nativeDir=process.env.CODEX_NATIVE_DIR,root=process.env.CODEX_PACKAGE_ROOT,seedTools=true}={}){
  const appFiles=path.dirname(home);
  root=root||path.join(appFiles,'packages');
  const manifest=JSON.parse(await fsp.readFile(path.join(seedPrefix,'runtime-manifest.json'),'utf8'));
  const alias=path.join(appFiles,'bundled-tools');
  await symlink(seedPrefix,alias);
  const marker=path.join(root,'.bootstrap.json');
  if(!fs.existsSync(marker)){
    if(fs.existsSync(root))throw new Error('软件包目录尚未完成初始化；请保留数据并查看 runtime.log。');
    const staging=root+'.installing';
    await fsp.rm(staging,{recursive:true,force:true});
    const prefix=path.join(staging,'files/usr');await fsp.mkdir(path.dirname(prefix),{recursive:true});
    const archive=path.join(seedPrefix,'share/codex/package-bootstrap.zip');
    const hash=crypto.createHash('sha256');for await(const chunk of fs.createReadStream(archive))hash.update(chunk);
    if(hash.digest('hex')!==manifest.bootstrap.sha256)throw new Error('基础软件包归档校验失败');
    await run(path.join(seedPrefix,'bin/unzip'),['-qo',archive,'-d',prefix],{timeout:180000,maxBuffer:1024*1024});
    const modesFile=path.join(prefix,'.codex-file-modes.json');
    if(fs.existsSync(modesFile)){
      const modes=JSON.parse(await fsp.readFile(modesFile,'utf8'));
      for(const[name,mode]of Object.entries(modes)){
        if(path.isAbsolute(name)||name.split('/').includes('..')||!Number.isInteger(mode)||(mode&~0o777))throw new Error('无效的基础软件包权限');
        await fsp.chmod(path.join(prefix,name),mode);
      }
      await fsp.unlink(modesFile);
    }
    for(const line of (await fsp.readFile(path.join(prefix,'SYMLINKS.txt'),'utf8')).trim().split('\n')){
      if(!line)continue;
      const [target,name]=line.split('←');
      if(!target||!name||path.isAbsolute(name)||name.split('/').includes('..'))throw new Error('无效的基础软件包链接');
      await symlink(target,path.join(prefix,name));
    }
    await fsp.unlink(path.join(prefix,'SYMLINKS.txt'));
    await fsp.mkdir(path.join(staging,'cache'),{recursive:true});
    await fsp.writeFile(path.join(prefix,'etc/apt/sources.list'),repository.DEFAULT_SOURCE);
    await fsp.mkdir(path.join(prefix,'etc/apt/apt.conf.d'),{recursive:true});
    await fsp.writeFile(path.join(prefix,'etc/apt/apt.conf.d/90codex-mobile'),
      'Acquire::Retries "2";\nAcquire::http::Timeout "30";\nAcquire::https::Timeout "30";\nAPT::Get::Assume-Yes "false";\n');
    await fsp.writeFile(path.join(staging,'.bootstrap.json'),JSON.stringify({schema:1,installedAt:new Date().toISOString(),bootstrap:manifest.bootstrap}));
    await fsp.rename(staging,root);
  }
  const prefix=path.join(root,'files/usr'),rootfs=path.join(root,'rootfs');
  await fsp.mkdir(path.join(prefix,'tmp'),{recursive:true});
  await fsp.mkdir(path.join(root,'.proot-tmp'),{recursive:true});
  const legacyHome=path.join(root,'files/home');
  if(fs.existsSync(legacyHome)&&(await fsp.lstat(legacyHome)).isSymbolicLink())await fsp.unlink(legacyHome);
  await fsp.mkdir(legacyHome,{recursive:true});
  if(seedTools)await seedFallback(prefix,seedPrefix,alias);
  await repository.ensureRepository(prefix);
  await fsp.mkdir(rootfs,{recursive:true});
  // /linkerconfig cannot be traversed by ordinary apps on some Android builds.
  // Supply a guest config for Bionic instead of polluting every command's stderr.
  await fsp.mkdir(path.join(rootfs,'linkerconfig'),{recursive:true});
  await fsp.writeFile(path.join(rootfs,'linkerconfig/ld.config.txt'),
    'dir.default = /data\ndir.default = /system\ndir.default = /apex\n[default]\nnamespace.default.isolated = false\nnamespace.default.search.paths = /system/${LIB}:/apex/com.android.runtime/${LIB}/bionic\n');
  for(const [name,target]of Object.entries({bin:USR+'/bin',usr:USR,etc:USR+'/etc',tmp:USR+'/tmp',sdcard:'/storage/emulated/0'}))await symlink(target,path.join(rootfs,name));
  const binds=SYSTEM_DIRS.filter(p=>fs.existsSync(p)).map(p=>[p,p]);
  binds.push([root,LEGACY],[appFiles,appFiles],[seedPrefix,seedPrefix],[nativeDir,nativeDir],[home,home],[home,LEGACY+'/files/home']);
  for(const [source,target]of binds){
    // Mountpoints must exist even when Termux has never been installed.
    const dest=path.join(rootfs,target);
    await fsp.mkdir(dest,{recursive:true});
  }
  const config={schema:1,root,prefix,rootfs,seedPrefix,home,nativeDir,binds,
    proot:path.join(nativeDir,manifest.executables.proot),loader:path.join(nativeDir,'libproot_loader.so')};
  await fsp.writeFile(path.join(root,'launch.json'),JSON.stringify(config));
  cached={filename:path.join(root,'launch.json'),value:config};
  process.env.CODEX_PACKAGE_ROOT=root;
  if(!fs.existsSync(path.join(root,'.configured'))){
    const target=invocation(USR+'/bin/bash',['--noprofile','--norc',USR+'/etc/termux/termux-bootstrap/second-stage/termux-bootstrap-second-stage.sh'],{cwd:home,env:process.env});
    const result=await run(target.command,target.args,{...target.options,timeout:180000,maxBuffer:2*1024*1024});
    if(result.stdout)process.stdout.write(result.stdout);
    if(result.stderr)process.stderr.write(result.stderr);
    await fsp.writeFile(path.join(root,'.configured'),new Date().toISOString());
  }
  return config;
}
let cached;
function configuration(env=process.env){
  if(!env.CODEX_PACKAGE_ROOT)return null;
  const filename=path.join(env.CODEX_PACKAGE_ROOT,'launch.json');
  if(!cached||cached.filename!==filename)cached={filename,value:JSON.parse(fs.readFileSync(filename,'utf8'))};
  return cached.value;
}
function invocation(command,args=[],options={}){
  const env={...(options.env||process.env)},config=configuration(env);
  if(!config||env.CODEX_PACKAGE_ACTIVE==='1')return {command,args,options};
  const cwd=options.cwd||config.home;
  const binds=[...config.binds];
  for(const directory of [cwd,...(options.bindPaths||[])])if(directory&&path.isAbsolute(directory)&&fs.existsSync(directory))binds.push([directory,directory]);
  const guest={
    HOME:config.home,PREFIX:USR,PATH:USR+'/bin:/system/bin',SHELL:USR+'/bin/bash',
    TMPDIR:USR+'/tmp',TMP:USR+'/tmp',TEMP:USR+'/tmp',LD_LIBRARY_PATH:USR+'/lib:'+config.seedPrefix+'/lib',
    TERMINFO:USR+'/share/terminfo',TERMINFO_DIRS:USR+'/share/terminfo:'+USR+'/lib/terminfo',
    SSL_CERT_FILE:USR+'/etc/tls/cert.pem',CURL_CA_BUNDLE:USR+'/etc/tls/cert.pem',NODE_EXTRA_CA_CERTS:USR+'/etc/tls/cert.pem',
    OPENSSL_CONF:USR+'/etc/tls/openssl.cnf',PYTHONHOME:USR,PYTHONUSERBASE:config.home+'/.local',
    GIT_EXEC_PATH:USR+'/libexec/git-core',GIT_TEMPLATE_DIR:USR+'/share/git-core/templates',
    npm_config_prefix:USR,npm_config_cache:config.home+'/.npm',TERMUX_APP_PACKAGE_MANAGER:'apt',
    TERMUX_MAIN_PACKAGE_FORMAT:'debian',TERMUX_PKG_NO_MIRROR_SELECT:'1',CODEX_PACKAGE_ACTIVE:'1'
  };
  const prootArgs=['--kill-on-exit','--rootfs='+config.rootfs];
  for(const[source,target]of binds)prootArgs.push('--bind='+source+':'+target);
  prootArgs.push('--cwd='+cwd,'/system/bin/env','-u','LD_PRELOAD',...Object.entries(guest).map(([key,value])=>key+'='+value),command,...args);
  // The launcher itself uses only the APK libraries. Guest processes get the
  // package prefix libraries above, so installing/upgrading packages is real.
  delete env.LD_PRELOAD;
  env.LD_LIBRARY_PATH=config.seedPrefix+'/lib:'+config.nativeDir;
  env.PROOT_LOADER=config.loader;env.PROOT_TMP_DIR=path.join(config.root,'.proot-tmp');
  const {bindPaths,...nativeOptions}=options;
  return {command:config.proot,args:prootArgs,options:{...nativeOptions,env}};
}
let refreshing;
async function refreshRepository({force=false}={}){
 const c=configuration();if(!c)return null;if(refreshing)return refreshing;
 const current=repository.repositoryState(c.prefix),now=Date.now();
 if(!force&&(now-Number(current.lastSuccess||0)<86400000||now-Number(current.lastAttempt||0)<3600000))return current;
 refreshing=(async()=>{
  const filename=path.join(c.prefix,'.codex-repository-status.json');
  await repository.writeJson(filename,{...current,phase:'updating',lastAttempt:now,message:'正在自动更新索引'});
  try{
   const target=invocation(USR+'/bin/apt-get',['-o','APT::Update::Error-Mode=any','-o','DPkg::Lock::Timeout=20','update'],{cwd:c.home});
   await run(target.command,target.args,{...target.options,timeout:90000,maxBuffer:2*1024*1024});
   await repository.writeJson(filename,{phase:'ready',lastAttempt:now,lastSuccess:Date.now(),message:'软件源索引已就绪'});
  }catch(error){
   await repository.writeJson(filename,{...current,phase:'retry',lastAttempt:now,message:'暂时无法更新，已保留现有索引，稍后自动重试'});
   console.warn('Repository refresh deferred:',error.code||error.message.split('\n')[0]);
  }
  return repository.repositoryState(c.prefix);
 })().finally(()=>{refreshing=null;});return refreshing;
}
function information(){const c=configuration();return c?{manager:'apt',prefix:c.prefix,guestPrefix:USR,persistent:true,automaticInstall:true,repository:repository.repositoryState(c.prefix)}:null;}
function instructions(){return configuration()?[
  '本 App 已提供真正的 Termux pkg/apt/dpkg 软件包环境，所有命令及其子进程均可使用。',
  '用户已允许为完成任务按需安装依赖。缺少命令、编译器或库时，请自行使用 pkg install -y <包名>；需要时先 pkg update。不要让用户到外部 Termux 安装。',
  '可用 pkg search/show 查找包，pkg upgrade 更新，pkg uninstall 卸载。C/C++ 使用 pkg install -y clang make；Python/npm 依赖也可按需安装。',
  '安装状态会跨会话和 App 更新保留。不要假定所有 Termux 扩展、需要 root 或依赖外部 Android 插件的功能均可用。',
  '先检查实际可用命令，安装后检查版本/运行结果；遇到真实网络或 Android 权限限制时如实说明。'
].join('\n'):'';}
module.exports={prepareEnvironment,configuration,invocation,information,refreshRepository,instructions,USR,LEGACY,quote};
