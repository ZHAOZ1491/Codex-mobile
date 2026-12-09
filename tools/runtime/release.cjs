'use strict';
const fs=require('node:fs');
const fsp=fs.promises;
const path=require('node:path');
const crypto=require('node:crypto');
const assert=require('node:assert/strict');
const {execFileSync,spawn}=require('node:child_process');
const ROOT=path.resolve(__dirname,'../..');
const BUILD=path.join(ROOT,'build');
const VERSION=require(path.join(ROOT,'package.json')).version;
async function hash(filename){const hash=crypto.createHash('sha256');for await(const chunk of fs.createReadStream(filename))hash.update(chunk);return hash.digest('hex');}
function archiveHash(filename,entry){return new Promise((resolve,reject)=>{
  const digest=crypto.createHash('sha256'),child=spawn('unzip',['-p',filename,entry],{stdio:['ignore','pipe','pipe']});let error='';
  child.stdout.on('data',chunk=>digest.update(chunk));child.stderr.on('data',chunk=>{error=(error+chunk).slice(-4096);});
  child.once('error',reject);child.once('close',code=>code===0?resolve(digest.digest('hex')):reject(new Error('Cannot verify '+entry+': '+error)));
});}
async function main(){
  const apk=path.join(BUILD,'Codex-mobile-'+VERSION+'.apk');
  const entries=execFileSync('jar',['tf',apk],{encoding:'utf8',maxBuffer:4*1024*1024}).split('\n');
  const embedded=JSON.parse(execFileSync('unzip',['-p',apk,'assets/runtime-manifest.json'],{encoding:'utf8'}));
  const expected=JSON.parse(await fsp.readFile(path.join(BUILD,'embedded/runtime-manifest.json'),'utf8'));
  assert.deepEqual(embedded,expected,'APK manifest is stale');
  const sourceManifest=JSON.parse(await fsp.readFile(path.join(ROOT,'runtime-manifest.json'),'utf8'));
  assert.equal(sourceManifest.version,expected.version,'Source runtime version is stale');
  assert.equal(sourceManifest.abi,expected.abi,'Source runtime ABI is stale');
  assert.equal(sourceManifest.coreVersion,expected.coreVersion,'Source Codex version is stale');
  assert.deepEqual(sourceManifest.executables,expected.executables,'Source executable manifest is stale');
  assert.deepEqual(sourceManifest.libraries,expected.libraries,'Source library manifest is stale');
  assert.deepEqual(sourceManifest.packages,expected.packages,'Source package manifest is stale');
  assert.equal(embedded.version,VERSION,'Runtime version is stale');
  for(const file of new Set([...Object.values(embedded.executables),...Object.values(embedded.libraries),'libcodex_compat.so','libproot_loader.so']))assert.ok(entries.includes('lib/arm64-v8a/'+file),'Missing APK native entry '+file);
  for(const name of ['app.js','bridge.cjs','package-runtime.cjs','repository.cjs','task-progress.cjs','index.html','chat.css','presentation.css']){
    const packaged=execFileSync('unzip',['-p',apk,'assets/'+name],{maxBuffer:4*1024*1024});
    assert.ok(packaged.equals(await fsp.readFile(path.join(ROOT,'app/src/main/assets',name))),'APK source mismatch: '+name);
  }
  assert.ok(entries.includes('assets/runtime-data.zip'));
  const runtimeData=path.join(BUILD,'embedded/runtime-data.zip');
  assert.equal(await archiveHash(apk,'assets/runtime-data.zip'),await hash(runtimeData),'APK runtime data is stale');
  assert.equal(await archiveHash(runtimeData,'share/codex/package-bootstrap.zip'),embedded.bootstrap.sha256,'Bundled bootstrap hash mismatch');
  execFileSync('unzip',['-tqq',apk],{stdio:'inherit',timeout:120000});
  const signer=execFileSync('apksigner',['verify','--verbose','--print-certs',apk],{encoding:'utf8',timeout:120000});
  assert.ok(signer.includes('9a88e343b1d9da935f05ac8dc54317609eeced5de7307086048aa4e6ef9fd2ff'),'Upgrade certificate changed');
  const badging=execFileSync('aapt2',['dump','badging',apk],{encoding:'utf8'});
  assert.ok(badging.includes("versionCode='13' versionName='"+VERSION+"'"));
  assert.ok(badging.includes("application-label:'Codex-mobile'"),'App label is stale');
  assert.ok(!badging.includes('com.termux.permission.RUN_COMMAND'));
  for(const permission of ['android.permission.WAKE_LOCK','android.permission.POST_PROMOTED_NOTIFICATIONS'])assert.ok(badging.includes(permission),'Missing screen/progress permission '+permission);
  const lockPolicy=execFileSync('aapt2',['dump','xmltree','--file','res/xml/lock_admin.xml',apk],{encoding:'utf8'});
  assert.deepEqual([...lockPolicy.matchAll(/E: ([\w-]+)/g)].map(match=>match[1]),['device-admin','uses-policies','force-lock'],'Unexpected device-admin policies');
  const androidManifest=execFileSync('aapt2',['dump','xmltree','--file','AndroidManifest.xml',apk],{encoding:'utf8',maxBuffer:1024*1024});
  assert.ok(androidManifest.includes('LockAdminReceiver')&&androidManifest.includes('android.permission.BIND_DEVICE_ADMIN'),'Missing protected task-lock receiver');
  const stage=path.join(BUILD,'release-source');
  await fsp.rm(stage,{recursive:true,force:true});await fsp.mkdir(stage,{recursive:true});
  for(const name of ['.gitignore','build.gradle','settings.gradle','build.sh','LICENSE','README.md','RELEASE_NOTES.md','VALIDATION.md','THIRD_PARTY_NOTICES.md','package.json','package-lock.json','tests','tools'])await fsp.cp(path.join(ROOT,name),path.join(stage,name),{recursive:true});
  await fsp.mkdir(path.join(stage,'app'),{recursive:true});
  await fsp.cp(path.join(ROOT,'app/src'),path.join(stage,'app/src'),{recursive:true});
  await fsp.copyFile(path.join(ROOT,'app/build.gradle'),path.join(stage,'app/build.gradle'));
  await fsp.copyFile(path.join(BUILD,'embedded/runtime-manifest.json'),path.join(stage,'runtime-manifest.json'));
  await fsp.cp(path.join(BUILD,'embedded/runtime-data/licenses'),path.join(stage,'third-party-licenses'),{recursive:true});
  const source=path.join(BUILD,'Codex-mobile-'+VERSION+'-source.zip');
  execFileSync('jar',['--create','--file',source,'--no-manifest','-C',stage,'.'],{stdio:'inherit'});
  execFileSync('unzip',['-tqq',source],{stdio:'inherit'});
  const sourceEntries=execFileSync('jar',['tf',source],{encoding:'utf8'}).split('\n');
  assert.ok(!sourceEntries.some(name=>/(?:^|\/)(?:build|node_modules|\.codex|\.git)\//.test(name)||/\.(?:keystore|apk|deb)$/.test(name)),'Unexpected private/build files in source ZIP');
  const download='/storage/emulated/0/Download';
  const artifacts=[];
  for(const filename of [apk,source]){
    const sha256=await hash(filename),size=(await fsp.stat(filename)).size;
    let target=filename;
    if(fs.existsSync(download)){target=path.join(download,path.basename(filename));await fsp.copyFile(filename,target+'.partial');await fsp.rename(target+'.partial',target);assert.equal(await hash(target),sha256);}
    artifacts.push({path:target,bytes:size,sha256});
  }
  const report={name:'Codex-mobile',author:'ZHAOZ1491',version:VERSION,package:'app.codex.termux',abi:'arm64-v8a',commandEntries:Object.keys(embedded.executables).length,sharedLibraries:Object.keys(embedded.libraries).length,packageManager:'Termux pkg / APT / dpkg via app-owned PRoot environment',bootstrap:embedded.bootstrap,executionSteps:'Todo-grouped chronological process with separate Markdown final reply',capsuleInteraction:'animated single-tap expansion/current stage, double-tap return, fixed or draggable',screenControl:{keepScreenOn:'opt-in; auto-lock and dark standby also hold the foreground screen during active work',autoLock:'opt-in; waits until all tasks end and app/overlay inactivity reaches system SCREEN_OFF_TIMEOUT, then force-locks; new interaction resets the delay',darkStandby:'low-brightness foreground view; same timeout and manual-stop exclusion',manualStopsExcluded:true,systemTimeoutChanged:false,observesOtherAppsInput:false,manualWakeup:false,installedAppTested:false},nativeLiveUpdates:'requested on supported systems; display controlled by Android',appOwnUidInstallationTested:false,artifacts};
  await fsp.writeFile(path.join(BUILD,'release-report.json'),JSON.stringify(report,null,2)+'\n');
  const checksums=artifacts.map(a=>a.sha256+'  '+path.basename(a.path)).join('\n')+'\n';
  await fsp.writeFile(path.join(BUILD,'Codex-mobile-'+VERSION+'-SHA256.txt'),checksums);
  if(fs.existsSync(download))await fsp.writeFile(path.join(download,'Codex-mobile-'+VERSION+'-SHA256.txt'),checksums);
  console.log(JSON.stringify(report,null,2));
}
main().catch(error=>{console.error(error.stack);process.exitCode=1;});
